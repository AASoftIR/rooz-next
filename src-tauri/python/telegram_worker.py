#!/usr/bin/env python3
"""OmniGet Telegram sidecar.

JSON-lines RPC over stdin/stdout. It intentionally uses the user's own Telegram
account/session and never bypasses Telegram access controls.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import sys
import traceback
from collections import deque
from datetime import datetime, timezone
from types import SimpleNamespace
import regex as safe_regex
from dataclasses import dataclass
from pathlib import Path
from telethon.tl.functions.account import GetAuthorizationsRequest
from typing import Any
from urllib.parse import urlparse

from telethon import TelegramClient, utils, types, events
from telethon.tl.functions import stories
from telethon.tl.functions.messages import SendMessageRequest
from telethon.errors import RandomIdDuplicateError
from telethon.tl.functions.bots import GetBotCommandsRequest, SetBotCommandsRequest
from telethon.errors import SessionPasswordNeededError
from telethon.tl.types import (
    DocumentAttributeAudio,
    DocumentAttributeAnimated,
    DocumentAttributeFilename,
    DocumentAttributeSticker,
    MessageMediaDocument,
    MessageMediaPhoto,
)

try:
    import socks
except Exception:
    socks = None


clients: dict[str, TelegramClient] = {}
client_proxy_urls: dict[str, str] = {}
login_state: dict[str, dict[str, Any]] = {}
write_lock = asyncio.Lock()
active_requests: dict[int, asyncio.Task] = {}
active_downloads: set[Path] = set()
client_locks: dict[str, asyncio.Lock] = {}
bot_inboxes: dict[str, deque] = {}
bot_dropped: dict[str, int] = {}
bot_clients: set[str] = set()
DOWNLOAD_CHUNK = 512 * 1024
# One incremental iterator per account and operation, never a full history scan per click.
search_sessions: dict[tuple[str, str], dict[str, Any]] = {}
search_locks: dict[tuple[str, str], asyncio.Lock] = {}



def jdefault(value: Any):
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


async def write(payload: dict[str, Any]):
    async with write_lock:
        sys.stdout.write(json.dumps(payload, ensure_ascii=False, default=jdefault) + "\n")
        sys.stdout.flush()


def proxy_from_url(raw: str | None):
    if not raw:
        return None
    if socks is None:
        raise RuntimeError("Explicit proxy requires PySocks; refusing a direct Telegram connection")
    p = urlparse(raw)
    if not p.hostname or not p.port:
        raise ValueError("Explicit Telegram proxy requires a host and port")
    scheme = p.scheme.lower()
    if scheme == "https":
        raise ValueError("Telegram worker does not support TLS to an HTTPS proxy; use a SOCKS endpoint such as Xray")
    kind = {
        "socks5": socks.SOCKS5,
        "socks5h": socks.SOCKS5,
        "socks4": socks.SOCKS4,
        "http": socks.HTTP,
    }.get(scheme)
    if kind is None:
        raise ValueError("Unsupported Telegram proxy protocol")
    return (kind, p.hostname, p.port, True, p.username, p.password)


def account_key(account: dict[str, Any]) -> str:
    return str(account["id"])


async def get_client(account: dict[str, Any], proxy_url: str | None = None, require_auth: bool = True) -> TelegramClient:
    key = account_key(account)
    async with client_locks.setdefault(key, asyncio.Lock()):
        return await _get_client_locked(account, proxy_url, require_auth)


async def _get_client_locked(account, proxy_url, require_auth):
    key = account_key(account)
    desired_proxy = str(proxy_url or "")
    client = clients.get(key)
    if client is not None and client_proxy_urls.get(key, "") != desired_proxy:
        # A settings change should actually take effect. Telethon binds the proxy to
        # the client connection, so recreate the client when the per-app proxy changes.
        try:
            await client.disconnect()
        finally:
            clients.pop(key, None)
            client_proxy_urls.pop(key, None)
            client = None
    if client is None:
        session_path = Path(account["session_path"])
        session_path.parent.mkdir(parents=True, exist_ok=True)
        client = TelegramClient(
            str(session_path),
            int(account["api_id"]),
            str(account["api_hash"]),
            proxy=proxy_from_url(proxy_url),
            connection_retries=5,
            retry_delay=1,
            request_retries=5,
            auto_reconnect=True,
        )
        inbox = bot_inboxes.setdefault(key, deque(maxlen=1000))
        async def capture_incoming(event):
            # No network call on the event handler; bounded memory, no persistent chat text.
            if key not in bot_clients or not event.chat_id or event.message.out:
                return
            if len(inbox) == inbox.maxlen:
                bot_dropped[key] = bot_dropped.get(key, 0) + 1
            inbox.append((int(event.chat_id), bool(event.is_private), event.message))
        client.add_event_handler(capture_incoming, events.NewMessage(incoming=True))
        clients[key] = client
        client_proxy_urls[key] = desired_proxy
    if not client.is_connected():
        await client.connect()
    if require_auth:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session is not authorized")
        if await client.is_bot(): bot_clients.add(key)
        else: bot_clients.discard(key)
    return client


def media_kind(message) -> str | None:
    if not message or not getattr(message, "media", None) or getattr(message, "noforwards", False) or getattr(message.media, "ttl_seconds", None):
        return None
    if isinstance(message.media, MessageMediaPhoto) and isinstance(message.media.photo, types.Photo):
        return "photo"
    if isinstance(message.media, MessageMediaDocument) and isinstance(message.media.document, types.Document):
        doc = message.media.document
        mime = (getattr(doc, "mime_type", "") or "").lower()
        for attr in getattr(doc, "attributes", []) or []:
            if isinstance(attr, DocumentAttributeAnimated):
                return "gif"
            if isinstance(attr, DocumentAttributeSticker):
                return "sticker"
            if isinstance(attr, DocumentAttributeAudio):
                return "voice" if getattr(attr, "voice", False) else "audio"
        if mime.startswith("video/"):
            return "video"
        if "gif" in mime:
            return "gif"
        if mime.startswith("image/"):
            return "photo"
        return "file"
    return None


def media_name(message) -> str:
    kind = media_kind(message) or "message"
    if isinstance(message.media, MessageMediaDocument):
        doc = message.media.document
        for attr in getattr(doc, "attributes", []) or []:
            if isinstance(attr, DocumentAttributeFilename) and attr.file_name:
                return attr.file_name
        ext = (getattr(doc, "mime_type", "") or "application/octet-stream").split("/")[-1].split("+")[0]
        return f"{kind}_{message.id}.{ext}"
    if kind == "photo":
        return f"photo_{message.id}.jpg"
    return f"{kind}_{message.id}"


def safe_media_filename(name: str) -> str:
    # Telegram filenames are untrusted; prevent path traversal, control chars,
    # unexpected separators and terminal escape sequences.
    basename = str(name).replace("\\", "/").split("/")[-1]
    basename = re.sub(r'[\x00-\x1f\x7f<>:"|?*]', "_", basename).strip(" .")
    return basename[:160] or "telegram-file"


def media_size(message) -> int:
    if isinstance(message.media, MessageMediaDocument):
        return int(getattr(message.media.document, "size", 0) or 0)
    if isinstance(message.media, MessageMediaPhoto):
        sizes = getattr(message.media.photo, "sizes", []) or []
        values = [int(getattr(x, "size", 0) or 0) for x in sizes]
        return max(values) if values else 0
    return 0


def msg_json(message, peer_title: str = "") -> dict[str, Any]:
    sender = getattr(message, "sender", None)
    sender_name = ""
    if sender:
        sender_name = " ".join(x for x in [getattr(sender, "first_name", None), getattr(sender, "last_name", None)] if x) or getattr(sender, "title", "") or getattr(sender, "username", "") or ""
    return {
        "id": int(message.id),
        "date": message.date.isoformat() if message.date else None,
        "text": getattr(message, "message", None) or "",
        "sender_id": int(getattr(message, "sender_id", 0) or 0),
        "sender_name": sender_name,
        "out": bool(getattr(message, "out", False)),
        "media_type": media_kind(message),
        "paid_stars": int(getattr(getattr(message, "media", None), "stars_amount", 0) or 0),
        "protected": bool(getattr(message, "noforwards", False)),
        "media_name": media_name(message) if media_kind(message) else None,
        "media_size": media_size(message) if media_kind(message) else 0,
        "peer_title": peer_title,
        "reply_to": int(getattr(message, "reply_to_msg_id", 0) or 0),
    }


async def method_login_start(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), require_auth=False)
    if await client.is_user_authorized():
        me = await client.get_me()
        return {"state": "authorized", "me": {"id": me.id, "first_name": me.first_name, "last_name": me.last_name, "username": me.username, "phone": me.phone}}
    sent = await client.send_code_request(str(account["phone"]))
    login_state[account_key(account)] = {"phone_code_hash": sent.phone_code_hash}
    return {"state": "code_sent", "phone_code_hash": sent.phone_code_hash}


async def method_login_bot(params: dict[str, Any]):
    """Authorize a Bot API token once, then retain only the Telethon session.

    Tokens must never be printed, logged, returned to the UI or stored in SQLite.
    """
    token = str(params.get("bot_token") or "").strip()
    if not token or ":" not in token:
        raise RuntimeError("Invalid Telegram bot token")
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), require_auth=False)
    try:
        if not await client.is_user_authorized():
            await client.sign_in(bot_token=token)
        me = await client.get_me()
        if not getattr(me, "bot", False):
            raise RuntimeError("The session does not belong to a Telegram bot")
        bot_clients.add(account_key(account))
    except Exception:
        raise RuntimeError("Bot authorization failed. Check your API ID, API hash, token, and proxy connection") from None
    return {"state": "authorized", "me": {"id": me.id, "username": me.username, "bot": True}}


async def method_login_code(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), require_auth=False)
    state = login_state.get(account_key(account), {})
    try:
        await client.sign_in(phone=str(account["phone"]), code=str(params["code"]), phone_code_hash=state.get("phone_code_hash"))
    except SessionPasswordNeededError:
        return {"state": "password_needed"}
    me = await client.get_me()
    return {"state": "authorized", "me": {"id": me.id, "first_name": me.first_name, "last_name": me.last_name, "username": me.username, "phone": me.phone}}


async def method_login_password(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), require_auth=False)
    await client.sign_in(password=str(params["password"]))
    me = await client.get_me()
    return {"state": "authorized", "me": {"id": me.id, "first_name": me.first_name, "last_name": me.last_name, "username": me.username, "phone": me.phone}}


async def method_forget_account(params):
    key = account_key(params["account"])
    async with client_locks.setdefault(key, asyncio.Lock()):
        client = clients.pop(key, None)
        if client is not None: await client.disconnect()
        client_proxy_urls.pop(key, None)
        login_state.pop(key, None)
        bot_inboxes.pop(key, None)
        bot_dropped.pop(key, None)
        bot_clients.discard(key)
        for session_key in list(search_sessions):
            if session_key[0] == key: search_sessions.pop(session_key, None)
    return {"disconnected": True}


async def method_check_connection(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), require_auth=True)
    me = await client.get_me()
    return {"ok": True, "me": {"id": me.id, "first_name": me.first_name, "last_name": me.last_name, "username": me.username, "bot": bool(me.bot)}, "live_inbox": len(bot_inboxes.get(account_key(account), ())) if me.bot else 0}


async def method_account_overview(params: dict[str, Any]):
    """Read-only account status and Telegram client sessions; no revoke/log-out."""
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    me = await client.get_me()
    is_bot = bool(getattr(me, "bot", False))
    auth = None if is_bot else await client(GetAuthorizationsRequest())
    rows = []
    for item in (auth.authorizations if auth else []):
        rows.append({
            "current": bool(item.current),
            "device_model": str(item.device_model or "")[:120],
            "platform": str(item.platform or "")[:80],
            "app_name": str(item.app_name or "")[:100],
            "app_version": str(item.app_version or "")[:60],
            "date_active": item.date_active.isoformat() if item.date_active else None,
            "country": str(item.country or "")[:100],
        })
    return {"me": {"id": int(me.id), "first_name": me.first_name, "last_name": me.last_name,
                   "username": me.username, "phone": me.phone, "premium": bool(getattr(me, "premium", False)), "bot": is_bot},
            "sessions": rows, "session_count": len(rows), "sessions_available": not is_bot, "connected": bool(client.is_connected())}


async def method_list_chats(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    limit = min(max(int(params.get("limit", 60)), 1), 200)
    offset = max(int(params.get("offset", 0)), 0)
    query = str(params.get("query", "") or "").casefold().strip()
    result = []
    if await client.is_bot():
        peers = {}
        for pid, private, message in reversed(list(bot_inboxes.get(account_key(account), ()))):
            if pid in peers: continue
            entity = getattr(message, "chat", None) or getattr(message, "sender", None)
            title = getattr(entity, "title", None) or getattr(entity, "first_name", None) or str(pid)
            username = getattr(entity, "username", None)
            if query and query not in f"{title} {username or ''} {pid}".casefold(): continue
            peers[pid] = {"id": pid, "title": title, "username": username, "unread_count": 0,
                "pinned": False, "archived": False, "is_user": private, "is_group": not private, "is_channel": False,
                "date": getattr(message, "date", None)}
        result = list(peers.values())[offset:offset+limit]
        return {"items": result, "next_offset": offset + len(result), "live_only": True}
    seen = 0
    # We cap scanning to keep the UI responsive. Search can scan more than a page.
    scan_limit = min(max(offset + limit * (8 if query else 1), limit), 1500)
    async for dialog in client.iter_dialogs(limit=scan_limit):
        title = dialog.name or "(untitled)"
        username = getattr(dialog.entity, "username", None)
        if query and query not in title.casefold() and (not username or query not in str(username).casefold()):
            continue
        if seen < offset:
            seen += 1
            continue
        entity = dialog.entity
        result.append({
            "id": int(dialog.id),
            "title": title,
            "username": username,
            "unread_count": int(dialog.unread_count or 0),
            "pinned": bool(dialog.pinned),
            "archived": bool(dialog.archived),
            "is_user": bool(dialog.is_user),
            "is_group": bool(dialog.is_group),
            "is_channel": bool(dialog.is_channel),
            "date": dialog.date.isoformat() if dialog.date else None,
        })
        seen += 1
        if len(result) >= limit:
            break
    return {"items": result, "next_offset": offset + len(result)}


async def history_stream(client, account, entity, peer_id, **options):
    if not await client.is_bot():
        async for message in client.iter_messages(entity, **options): yield message
        return
    offset = int(options.get("offset_id", 0) or 0)
    min_id = int(options.get("min_id", 0) or 0)
    limit = int(options.get("limit", 100) or 100)
    rows = {m.id: m for pid, _, m in bot_inboxes.get(account_key(account), ()) if pid == peer_id and m.id > min_id and (not offset or m.id < offset)}
    for message in sorted(rows.values(), key=lambda m: m.id, reverse=not options.get("reverse", False))[:limit]: yield message


async def method_list_messages(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    limit = min(max(int(params.get("limit", 50)), 1), 100)
    offset_id = max(int(params.get("offset_id", 0)), 0)
    entity = await client.get_entity(peer_id)
    title = getattr(entity, "title", None) or " ".join(x for x in [getattr(entity, "first_name", None), getattr(entity, "last_name", None)] if x) or getattr(entity, "username", "") or str(peer_id)
    if await client.is_bot():
        messages = sorted((m for pid, _, m in bot_inboxes.get(account_key(account), ()) if pid == peer_id and (not offset_id or m.id < offset_id)), key=lambda m: m.id, reverse=True)[:limit]
    else:
        messages = await client.get_messages(entity, limit=limit, offset_id=offset_id)
    # Use cached sender metadata; missing sender names must not trigger one RPC per row.
    items = []
    for m in messages:
        row = msg_json(m, title)
        if row["paid_stars"]:
            assets = archive_assets(m)
            row["paid_available"] = sum(a["state"] == "available" for a in assets)
            row["paid_locked"] = sum(a["state"] == "locked" for a in assets)
        items.append(row)
    return {"title": title, "items": items, "next_offset_id": items[-1]["id"] if items else offset_id}


async def method_list_media(params: dict[str, Any]):
    """Page downloadable media from a chat without loading the full message history."""
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    limit = min(max(int(params.get("limit", 60)), 1), 150)
    offset_id = max(int(params.get("offset_id", 0)), 0)
    media_types = set(params.get("media_types") or [])
    query = str(params.get("query", "")).strip().casefold()
    entity = await client.get_entity(peer_id)
    if getattr(entity, "noforwards", False): raise ValueError("This chat restricts saving media")
    title = getattr(entity, "title", None) or " ".join(
        x for x in [getattr(entity, "first_name", None), getattr(entity, "last_name", None)] if x
    ) or getattr(entity, "username", "") or str(peer_id)
    items = []
    last_scanned = offset_id
    scan_limit = min(max(limit * 3, 90), 200)
    scanned = 0
    # Server-side filters skip irrelevant messages instead of fetching hundreds
    # of text-only messages. Keep local filename/caption matching for correctness.
    filters = {"voice": types.InputMessagesFilterVoice, "gif": types.InputMessagesFilterGif,
               "file": types.InputMessagesFilterDocument, "video": types.InputMessagesFilterVideo}
    selected = next(iter(media_types)) if len(media_types) == 1 else None
    server_filter = filters.get(selected) if selected and not await client.is_bot() else None
    min_size = max(0, int(params.get("min_size", 0) or 0))
    max_size = max(0, int(params.get("max_size", 0) or 0))
    options = {"filter": server_filter()} if server_filter else {}
    async for m in history_stream(client, account, entity, peer_id, offset_id=offset_id, limit=scan_limit, **options):
        scanned += 1
        last_scanned = int(m.id)
        kind = media_kind(m)
        if not kind:
            continue
        if media_types and kind not in media_types:
            continue
        data = msg_json(m, title)
        if data["media_size"] < min_size or (max_size and data["media_size"] > max_size):
            continue
        haystack = f"{data.get('text', '')} {data.get('media_name', '')}".casefold()
        if query and query not in haystack:
            continue
        items.append(data)
        if len(items) >= limit:
            break
    return {
        "title": title,
        "items": items,
        "next_offset_id": last_scanned,
        "scanned": scanned,
        "server_filtered": bool(server_filter),
        "has_more": bool(scanned and (len(items) >= limit or scanned >= scan_limit)),
    }


async def method_search_messages(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    q = str(params.get("query", "")).strip()
    limit = min(max(int(params.get("limit", 50)), 1), 100)
    entity = await client.get_entity(peer_id)
    title = getattr(entity, "title", None) or getattr(entity, "username", "") or str(peer_id)
    items = []
    async for m in history_stream(client, account, entity, peer_id, search=q, limit=limit):
        if await client.is_bot() and q.casefold() not in (getattr(m, "message", "") or "").casefold(): continue
        items.append(msg_json(m, title))
    return {"title": title, "items": items}


def peer_title_cached(entity, peer_id):
    return (getattr(entity, "title", None) or " ".join(
        x for x in (getattr(entity, "first_name", None), getattr(entity, "last_name", None)) if x
    ) or getattr(entity, "username", None) or str(peer_id))


def catalog_dialog(dialog):
    entity = dialog.entity
    return {"id": int(dialog.id), "title": dialog.name or peer_title_cached(entity, dialog.id),
            "username": getattr(entity, "username", None), "unread_count": int(dialog.unread_count or 0),
            "pinned": bool(dialog.pinned), "archived": bool(dialog.archived), "is_user": bool(dialog.is_user),
            "is_group": bool(dialog.is_group), "is_channel": bool(dialog.is_channel), "date": dialog.date}


async def catalog_rows(client, account):
    if await client.is_bot():
        seen = set()
        for pid, private, message in reversed(list(bot_inboxes.get(account_key(account), ()))):
            if pid in seen: continue
            seen.add(pid)
            entity = getattr(message, "chat", None) or getattr(message, "sender", None)
            yield {"id": pid, "title": peer_title_cached(entity, pid), "username": getattr(entity, "username", None),
                   "unread_count": 0, "pinned": False, "archived": False, "is_user": private,
                   "is_group": not private, "is_channel": False, "date": getattr(message, "date", None)}
        return
    # folder=None (Telethon default) includes ordinary and archived dialogs.
    async for dialog in client.iter_dialogs(limit=None):
        yield catalog_dialog(dialog)


def search_message_row(message, peer_id, scope):
    chat = getattr(message, "chat", None)
    title = "Saved Messages" if scope == "saved" else peer_title_cached(chat, peer_id)
    row = msg_json(message, title)
    row.update({"peer_id": peer_id, "peer_title": title})
    if row["paid_stars"]:
        assets = archive_assets(message)
        row["paid_available"] = sum(a["state"] == "available" for a in assets)
        row["paid_locked"] = sum(a["state"] == "locked" for a in assets)
    return row


async def global_rows(client, account, query, scope):
    if await client.is_bot():
        if scope == "saved": raise ValueError("Bot accounts have no Saved Messages; use All chats (live inbox)")
        seen = set()
        for pid, _, message in reversed(list(bot_inboxes.get(account_key(account), ()))):
            key = (pid, message.id)
            if key in seen: continue
            seen.add(key)
            row = search_message_row(message, pid, scope)
            if query.casefold() in (str(row.get("text") or "") + " " + str(row.get("media_name") or "")).casefold():
                yield row
        return
    # Telethon already supplies chat_id and cached entities with the search result.
    # Avoid an extra network lookup for every result (N+1 requests).
    async for message in client.iter_messages("me" if scope == "saved" else None, search=query, limit=None):
        pid = int(getattr(message, "chat_id", 0) or 0)
        if not pid:
            peer = getattr(message, "peer_id", None)
            if peer is not None: pid = int(utils.get_peer_id(peer))
        if pid: yield search_message_row(message, pid, scope)


async def incremental_page(params, kind):
    account = params["account"]
    key = (account_key(account), kind)
    scan_id = str(params.get("scan_id", ""))[:100]
    offset = max(0, int(params.get("offset", 0)))
    limit = min(100, max(1, int(params.get("limit", 50))))
    query = str(params.get("query", "")).strip()[:512]
    scope = str(params.get("scope", "all"))
    if kind == "search" and (not query or scope not in {"all", "saved"}):
        raise ValueError("Enter a search query and valid scope")
    if not scan_id: raise ValueError("Missing search session ID")
    async with search_locks.setdefault(key, asyncio.Lock()):
        client = await get_client(account, params.get("proxy_url"), True)
        signature = (scan_id, query, scope)
        session = search_sessions.get(key)
        if session is None or session["signature"] != signature or session["client"] is not client:
            if offset: raise RuntimeError("Search session expired or route changed; refresh to start again")
            rows = catalog_rows(client, account) if kind == "catalog" else global_rows(client, account, query, scope)
            session = {"signature": signature, "client": client, "rows": rows, "offset": 0, "last": None}
            search_sessions[key] = session
        if session["last"] and session["last"][0] == offset:
            return session["last"][1]  # retry of a page whose reply was lost
        if offset != session["offset"]: raise ValueError("Search cursor changed; refresh to start again")
        async def collect():
            items = []
            for _ in range(limit):
                try: items.append(await anext(session["rows"]))
                except StopAsyncIteration: return items, False
            return items, True
        try:
            items, more = await asyncio.wait_for(collect(), timeout=20)
        except asyncio.TimeoutError as exc:
            search_sessions.pop(key, None)
            raise RuntimeError("Telegram search page timed out; check the selected proxy route and refresh") from exc
        except (Exception, asyncio.CancelledError):
            search_sessions.pop(key, None)
            raise
        response = {"items": items, "next_offset": offset + len(items), "has_more": more,
                    "live_only": bool(await client.is_bot())}
        session["offset"] = response["next_offset"]
        session["last"] = (offset, response)
        return response


async def method_catalog_page(params):
    return await incremental_page(params, "catalog")


async def method_search_page(params):
    return await incremental_page(params, "search")


async def method_global_search(params: dict[str, Any]):
    # Backward-compatible first-page entry point.
    client = await get_client(params["account"], params.get("proxy_url"), True)
    query = str(params.get("query", "")).strip()
    scope = str(params.get("scope", "all"))
    if not query: return {"items": [], "scope": scope, "query": query}
    rows = []
    async for row in global_rows(client, params["account"], query, scope):
        rows.append(row)
        if len(rows) >= min(200, max(1, int(params.get("limit", 80)))): break
    return {"items": rows, "scope": scope, "query": query}


def rule_matches(text: str, mode: str, pattern: str) -> bool:
    text = (text or "")[:16384]
    pattern = pattern or ""
    if len(pattern) > 512:
        raise ValueError("Pattern exceeds 512 characters")
    if mode not in {"contains", "equals", "starts_with", "ends_with", "regex"}:
        raise ValueError("Unknown match mode")
    if not pattern:
        return True
    if mode == "regex":
        try:
            return safe_regex.search(pattern, text, safe_regex.I, timeout=0.05) is not None
        except (safe_regex.error, TimeoutError) as exc:
            raise ValueError("Invalid or too expensive reply regex") from exc
    text_cf, pat = text.casefold(), pattern.casefold()
    if mode == "equals": return text_cf.strip() == pat.strip()
    if mode == "starts_with": return text_cf.startswith(pat)
    if mode == "ends_with": return text_cf.endswith(pat)
    return pat in text_cf


async def method_test_reply_rule(params):
    text = str(params.get("text", ""))
    matched = rule_matches(text, str(params.get("match_mode", "contains")), str(params.get("pattern", "")))
    values = {"message": text, "sender": str(params.get("sender", "Sample sender")), "chat": str(params.get("chat", "Sample chat"))}
    response = re.sub(r"\{(message|sender|chat)\}", lambda m: values[m.group(1)], str(params.get("response_text", "")))
    return {"matched": matched, "response": response[:4096], "sends_message": False}


async def reply_candidate(messages, pid, title, last, created, mode, pattern):
    """Return cursor before the first match; caller ACKs only after successful action."""
    newest = last
    async for m in messages:
        mid = int(m.id)
        if mid <= newest:
            continue
        date = getattr(m, "date", None)
        sender = getattr(m, "sender", None)
        if sender is None and getattr(m, "sender_id", None) and not getattr(m, "out", False):
            sender = await m.get_sender()
        if (getattr(m, "out", False) or getattr(m, "action", None) or getattr(sender, "bot", False)
                or (date and date.timestamp() < created) or not rule_matches(getattr(m, "message", "") or "", mode, pattern)):
            newest = mid
            continue
        row = msg_json(m, title)
        row.update({"peer_id": pid, "peer_title": title})
        return newest, row
    return newest, None


async def method_scan_reply_rule(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params.get("peer_id", 0) or 0)
    only_private = bool(params.get("only_private", True))
    mode, pattern = str(params.get("match_mode", "contains")), str(params.get("pattern", ""))
    rule_matches("", mode, pattern)  # Validate even when no messages arrive.
    created = max(0, int(params.get("created_at", 0) or 0))
    if not created:
        created = int(datetime.now(timezone.utc).timestamp())
    cursors = {str(k): int(v or 0) for k, v in dict(params.get("cursor") or {}).items() if str(k).lstrip("-").isdigit()}
    max_chats = min(max(int(params.get("max_chats", 100)), 1), 300)
    max_results = min(max(int(params.get("max_results", 40)), 1), 100)
    candidates, errors = [], []
    if await client.is_bot():
        # Bots cannot enumerate arbitrary history. Consume incoming updates since connection.
        grouped = {}
        for pid, private, msg in list(bot_inboxes.get(account_key(account), ())):
            if (peer_id and pid != peer_id) or (only_private and not private):
                continue
            grouped.setdefault(pid, []).append(msg)
        for pid, rows in grouped.items():
            async def stream():
                for msg in sorted(rows, key=lambda m: m.id):
                    yield msg
            try:
                cursor, row = await reply_candidate(stream(), pid, str(pid), cursors.get(str(pid), 0), created, mode, pattern)
                cursors[str(pid)] = cursor
                if row: candidates.append(row)
            except Exception as exc:
                errors.append(f"Chat {pid}: {type(exc).__name__}: {exc}")
            if len(candidates) >= max_results: break
        return {"items": candidates, "cursor": cursors, "errors": errors, "mode": "live_bot", "dropped_updates": bot_dropped.get(account_key(account), 0)}
    targets = []
    if peer_id:
        entity = await client.get_entity(peer_id)
        if only_private and not isinstance(entity, types.User):
            raise ValueError("Private-only rule requires a user chat")
        targets.append((peer_id, entity))
    else:
        async for dialog in client.iter_dialogs(limit=max_chats):
            if only_private and not dialog.is_user: continue
            targets.append((int(dialog.id), dialog.entity))
    for pid, entity in targets:
        key = str(pid)
        last = cursors.get(key, 0)
        title = getattr(entity, "title", None) or getattr(entity, "first_name", None) or getattr(entity, "username", None) or str(pid)
        try:
            # Start at rule creation, including messages from newly appearing dialogs.
            options = {"min_id": last, "limit": 30, "reverse": True}
            if not last: options["offset_date"] = datetime.fromtimestamp(created, timezone.utc)
            cursor, row = await reply_candidate(client.iter_messages(entity, **options), pid, title, last, created, mode, pattern)
            cursors[key] = cursor
            if row: candidates.append(row)
        except Exception as exc:
            errors.append(f"Chat {pid}: {type(exc).__name__}: {exc}")
        if len(candidates) >= max_results: break
    return {"items": candidates, "cursor": cursors, "errors": errors, "mode": "history"}


async def method_send_rule_reply(params):
    client = await get_client(params["account"], params.get("proxy_url"), True)
    peer = await client.get_input_entity(int(params["peer_id"]))
    # Stable random_id lets Telegram deduplicate an uncertain retry of this reply.
    key = f'{account_key(params["account"])}:{params["rule_id"]}:{params["peer_id"]}:{params["reply_to"]}'
    random_id = int.from_bytes(hashlib.sha256(key.encode()).digest()[:8], "little", signed=True) or 1
    try:
        await client(SendMessageRequest(peer=peer, message=str(params["text"])[:4096], random_id=random_id,
            reply_to=types.InputReplyToMessage(reply_to_msg_id=int(params["reply_to"]))))
    except RandomIdDuplicateError:
        pass
    return {"sent": True}


async def method_send_message(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    text = str(params.get("text", ""))
    if not text.strip():
        raise ValueError("Message is empty")
    msg = await client.send_message(peer_id, text, reply_to=params.get("reply_to") or None)
    return msg_json(msg)


def resume_offset(partial: Path, identity_path: Path, identity: dict, total: int) -> int:
    """Only reuse aligned bytes of the exact same remote document."""
    try:
        if partial.is_symlink() or identity_path.is_symlink():
            raise RuntimeError("Refusing symlink in Telegram staging path")
        if json.loads(identity_path.read_text()) == identity:
            length = partial.stat().st_size
            if 0 <= length <= total:
                return length if length == total else length // DOWNLOAD_CHUNK * DOWNLOAD_CHUNK
    except (OSError, ValueError):
        pass
    return 0


async def download_document(client, msg, partial: Path, identity_path: Path, identity: dict, total: int, progress):
    offset = resume_offset(partial, identity_path, identity, total)
    # Reset old bytes before recording a new identity, so a crash cannot associate
    # data from a previous document with the current one.
    with partial.open("r+b" if partial.exists() else "xb") as fd:
        fd.truncate(offset)
        fd.seek(offset)
        fd.flush()
        identity_path.write_text(json.dumps(identity))
        current = offset
        await progress(current, total)
        if current < total:
            stream = client.iter_download(msg.media, offset=offset, request_size=DOWNLOAD_CHUNK,
                                          chunk_size=DOWNLOAD_CHUNK, file_size=total)
            try:
                async for chunk in stream:
                    if current + len(chunk) > total:
                        raise RuntimeError("Telegram document exceeded expected size")
                    fd.write(chunk)
                    current += len(chunk)
                    await progress(current, total)
            finally:
                await stream.close()
        if current != total:
            raise RuntimeError(f"Incomplete Telegram document: {current}/{total} bytes")
        fd.flush()
        os.fsync(fd.fileno())
    return offset


def media_wrapper(parent, media):
    return SimpleNamespace(id=parent.id, media=media, date=getattr(parent, "date", None),
        message=getattr(parent, "message", getattr(parent, "caption", "")) or "", sender=None,
        sender_id=0, out=False, reply_to_msg_id=0, noforwards=False)


def media_identity(message):
    media = message.media
    payload = getattr(media, "document", None) or getattr(media, "photo", None)
    return str(int(getattr(payload, "id", 0) or 0))


def archive_assets(message, source_kind="message"):
    """Enumerate only actual document/photo constructors returned by Telegram."""
    media = getattr(message, "media", None)
    if not media: return []
    if getattr(message, "noforwards", False) or getattr(media, "ttl_seconds", None):
        return [{"id": int(message.id), "state": "protected", "source_kind": source_kind, "asset_index": -1, "media_size": 0}]
    if isinstance(media, types.MessageMediaPaidMedia):
        rows = []
        for index, item in enumerate(media.extended_media):
            if isinstance(item, types.MessageExtendedMedia):
                wrapped = media_wrapper(message, item.media)
                if media_kind(wrapped):
                    rows.append({**msg_json(wrapped), "source_kind": source_kind, "asset_index": index, "state": "available", "media_id": media_identity(wrapped), "stars": int(media.stars_amount)})
            elif isinstance(item, types.MessageExtendedMediaPreview):
                rows.append({"id": int(message.id), "source_kind": source_kind, "asset_index": index, "state": "locked", "stars": int(media.stars_amount), "media_size": 0})
        return rows
    wrapped = media_wrapper(message, media)
    if not media_kind(wrapped): return []
    return [{**msg_json(wrapped), "source_kind": source_kind, "asset_index": -1, "state": "available", "media_id": media_identity(wrapped), "stars": 0}]


async def method_resolve_peer(params):
    client = await get_client(params["account"], params.get("proxy_url"), True)
    raw = str(params.get("peer", "")).strip()
    if raw.lower() == "me": target = "me"
    elif re.fullmatch(r"-?[0-9]{1,16}", raw): target = int(raw)
    else:
        raw = re.sub(r"^https://t\.me/", "", raw, flags=re.I).lstrip("@").rstrip("/")
        if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{2,63}", raw): raise ValueError("Enter a chat ID or public Telegram username")
        target = raw
    peer = await client.get_entity(target)
    return {"id": int(utils.get_peer_id(peer)), "title": getattr(peer, "title", None) or getattr(peer, "first_name", None) or str(target)}


async def method_watcher_cursor(params):
    client = await get_client(params["account"], params.get("proxy_url"), True)
    pid = int(params["peer_id"])
    if await client.is_bot():
        newest = max((m.id for peer, _, m in bot_inboxes.get(account_key(params["account"]), ()) if peer == pid), default=0)
    else:
        rows = await client.get_messages(pid, limit=1)
        newest = int(rows[0].id) if rows else 0
    return {"max_id": newest}


async def method_archive_page(params):
    client = await get_client(params["account"], params.get("proxy_url"), True)
    if await client.is_bot(): raise ValueError("Chat-history export requires a user account")
    peer = await client.get_entity(int(params["peer_id"]))
    if getattr(peer, "noforwards", False): raise ValueError("This chat restricts saving media")
    message_id = int(params.get("message_id", 0) or 0)
    if message_id > 0:
        message = await client.get_messages(peer, ids=message_id)
        if not message: raise ValueError("Message is unavailable to this account")
        return {"items": archive_assets(message), "next_offset_id": message_id, "scanned": 1, "has_more": False}
    offset = max(0, int(params.get("offset_id", 0)))
    limit = min(200, max(1, int(params.get("limit", 200))))
    scanned, rows, cursor = 0, [], offset
    async for message in client.iter_messages(peer, offset_id=offset, limit=limit):
        scanned += 1
        cursor = int(message.id)
        rows.extend(archive_assets(message))
    return {"items": rows, "next_offset_id": cursor, "scanned": scanned, "has_more": scanned == limit and cursor != offset}


async def method_story_page(params):
    client = await get_client(params["account"], params.get("proxy_url"), True)
    if await client.is_bot(): raise ValueError("Stories require a user account")
    peer = await client.get_input_entity(int(params["peer_id"]))
    mode = str(params.get("mode", "active"))
    offset = max(0, int(params.get("offset_id", 0)))
    if mode == "active":
        result = await client(stories.GetPeerStoriesRequest(peer=peer))
        items = result.stories.stories
    elif mode == "pinned":
        result = await client(stories.GetPinnedStoriesRequest(peer=peer, offset_id=offset, limit=100))
        items = result.stories
    else: raise ValueError("Unknown story collection")
    rows = [row for story in items if isinstance(story, types.StoryItem) for row in archive_assets(story, "story")]
    cursor = int(items[-1].id) if items else offset
    return {"items": rows, "scanned": len(items), "next_offset_id": cursor, "has_more": mode == "pinned" and len(items) == 100 and cursor != offset}


async def resolve_download_media(client, peer_id, message_id, source_kind, asset_index, account=None, expected_id=None):
    if source_kind == "story":
        if await client.is_bot(): raise ValueError("Stories require a user account")
        peer = await client.get_input_entity(peer_id)
        result = await client(stories.GetStoriesByIDRequest(peer=peer, id=[message_id]))
        parent = next((m for m in result.stories if isinstance(m, types.StoryItem) and m.id == message_id), None)
    elif source_kind == "message":
        if await client.is_bot():
            peer = await client.get_entity(peer_id)
            if getattr(peer, "noforwards", False): raise RuntimeError("This chat restricts saving media")
            parent = next((m for pid, _, m in reversed(list(bot_inboxes.get(account_key(account), ()))) if pid == peer_id and m.id == message_id), None)
        else:
            peer = await client.get_entity(peer_id)
            if getattr(peer, "noforwards", False): raise RuntimeError("This chat restricts saving media")
            parent = await client.get_messages(peer, ids=message_id)
    else: raise ValueError("Unknown media source")
    if not parent or not getattr(parent, "media", None): raise RuntimeError("Media unavailable or expired")
    if getattr(parent, "noforwards", False): raise RuntimeError("Telegram restricts saving this media")
    media = parent.media
    if isinstance(media, types.MessageMediaPaidMedia):
        if asset_index < 0 or asset_index >= len(media.extended_media): raise RuntimeError("Choose an unlocked paid-media item in Chat Archive")
        item = media.extended_media[asset_index]
        if not isinstance(item, types.MessageExtendedMedia): raise RuntimeError("Stars media is locked; unlock it in Telegram first")
        media = item.media
    elif asset_index != -1: raise RuntimeError("Media item changed; rescan the archive")
    msg = media_wrapper(parent, media) if source_kind == "story" or asset_index >= 0 else parent
    if not media_kind(msg): raise RuntimeError("No accessible downloadable document or photo")
    if expected_id is not None and str(expected_id) != media_identity(msg): raise RuntimeError("Media identity changed; rescan the archive")
    return msg


async def method_download_media(params: dict[str, Any], request_id: int):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    message_id = int(params["message_id"])
    output_dir = Path(params["output_dir"]).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    source_kind = str(params.get("source_kind", "message"))
    asset_index = int(params.get("asset_index", -1))
    msg = await resolve_download_media(client, peer_id, message_id, source_kind, asset_index, account, params.get("expected_media_id"))
    total = media_size(msg)
    doc = getattr(msg.media, "document", None)
    photo = getattr(msg.media, "photo", None)
    media_id = int(getattr(doc or photo, "id", 0) or 0)
    safe_name = safe_media_filename(media_name(msg))
    # Limit UTF-8 byte length, including staging suffix and metadata filename.
    if len(safe_name.encode("utf-8")) > 120:
        suffix = Path(safe_name).suffix.encode("utf-8")[:20].decode("utf-8", "ignore")
        safe_name = Path(safe_name).stem.encode("utf-8")[:100].decode("utf-8", "ignore") + suffix
    account_tag = hashlib.sha256(account_key(account).encode()).hexdigest()[:16]
    prefix = f"{source_kind}_{asset_index}_" if source_kind != "message" or asset_index >= 0 else ""
    target = output_dir / f"{account_tag}_{peer_id}_{prefix}{message_id}_{media_id}_{safe_name}"
    if target in active_downloads:
        raise RuntimeError("This Telegram file is already downloading")
    active_downloads.add(target)
    try:
        if target.is_symlink():
            raise RuntimeError("Refusing symlink as Telegram output")
        if target.exists() and total > 0 and target.stat().st_size == total and doc and media_id:
            return {"path": str(target), "size": total, "media_type": media_kind(msg),
                    "message": msg_json(msg), "already_present": True}
        if target.exists():
            raise RuntimeError("Telegram output already exists with an unexpected size; move it before retrying")
        partial = target.with_name(f".{target.stem}.omniget-part{target.suffix}")
        identity_path = partial.with_name(partial.name + ".json")
        if partial.is_symlink() or identity_path.is_symlink():
            raise RuntimeError("Refusing symlink in Telegram staging path")
        last_emit = 0.0
        async def progress(current, total_arg):
            nonlocal last_emit
            now = asyncio.get_running_loop().time()
            if now - last_emit >= 0.5 or current >= total_arg:
                last_emit = now
                await write({"event": "progress", "request_id": request_id, "current": int(current), "total": int(total_arg or total or 0)})
        resumed = 0
        if doc and media_id and total > 0:
            identity = {"account": account_tag, "peer": peer_id, "message": message_id, "document": media_id, "size": total}
            resumed = await download_document(client, msg, partial, identity_path, identity, total, progress)
            saved = str(partial)
        else:
            # Photos and unknown media types use Telethon's existing complete-file path.
            if partial.exists():
                partial.unlink()
            saved = await client.download_media((doc or photo) if source_kind == "story" or asset_index >= 0 else msg, file=str(partial), progress_callback=progress)
        if not saved or not Path(saved).is_file():
            raise RuntimeError("Telegram returned no completed file")
        actual = os.path.getsize(saved)
        if total > 0 and media_kind(msg) != "photo" and actual != total:
            raise RuntimeError(f"Incomplete Telegram file: {actual}/{total} bytes")
        # Atomic no-clobber publication on the same filesystem.
        try:
            os.link(saved, target)
        except OSError as exc:
            raise RuntimeError("Could not publish Telegram file without overwriting; use a filesystem supporting hard links") from exc
        Path(saved).unlink()
        identity_path.unlink(missing_ok=True)
        return {"path": str(target), "size": int(actual), "media_type": media_kind(msg), "message": msg_json(msg), "resumed_bytes": resumed}
    finally:
        active_downloads.discard(target)


async def method_scan_media(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    min_id = max(int(params.get("min_id", 0)), 0)
    limit = min(max(int(params.get("limit", 100)), 1), 500)
    media_types = set(params.get("media_types") or [])
    pattern = params.get("caption_regex")
    if pattern and len(pattern) > 512: raise ValueError("Watcher pattern exceeds 512 characters")
    rx = safe_regex.compile(pattern, safe_regex.IGNORECASE) if pattern else None
    entity = await client.get_entity(peer_id)
    title = getattr(entity, "title", None) or getattr(entity, "username", "") or str(peer_id)
    items = []
    max_id = min_id
    # reverse=True returns oldest -> newest, which makes automation cursors safe.
    async def stream():
        if await client.is_bot():
            rows = sorted((m for pid, _, m in bot_inboxes.get(account_key(account), ()) if pid == peer_id and m.id > min_id), key=lambda m: m.id)
            for m in rows[:limit]: yield m
        else:
            async for m in client.iter_messages(entity, min_id=min_id, limit=limit, reverse=True): yield m
    if getattr(entity, "noforwards", False): raise ValueError("This chat restricts saving media")
    async for m in stream():
        max_id = max(max_id, int(m.id))
        kind = media_kind(m)
        if not kind:
            continue
        if media_types and kind not in media_types:
            continue
        if rx and not rx.search((m.message or "")[:16384], timeout=0.05):
            continue
        items.append(msg_json(m, title))
    return {"items": items, "max_id": max_id, "title": title}


async def method_resolve_link(params: dict[str, Any]):
    """Resolve a t.me message link through the authenticated account.

    Supports public channel/group links and private ``/c/<id>/.../<message>`` links
    for chats the account can already access. No join/access bypass is attempted.
    """
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    raw = str(params.get("url", "")).strip()
    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    if parsed.hostname not in {"t.me", "telegram.me", "www.t.me", "www.telegram.me"}:
        raise ValueError("Not a Telegram t.me message link")
    parts = [p for p in parsed.path.split("/") if p]
    if parts and parts[0] == "s":
        parts = parts[1:]
    if len(parts) < 2:
        raise ValueError("The Telegram link does not point to a message")

    numeric = [int(p) for p in parts[1:] if p.isdigit()]
    if not numeric:
        raise ValueError("The Telegram link has no message id")
    message_id = numeric[-1]

    if parts[0] == "c":
        if len(parts) < 3 or not parts[1].isdigit():
            raise ValueError("Invalid private Telegram message link")
        peer_ref: Any = int(f"-100{parts[1]}")
    else:
        peer_ref = parts[0]

    entity = await client.get_entity(peer_ref)
    peer_id = int(utils.get_peer_id(entity))
    msg = await client.get_messages(entity, ids=message_id)
    if not msg:
        raise RuntimeError("Message was not found or this account cannot access it")
    title = getattr(entity, "title", None) or " ".join(
        x for x in [getattr(entity, "first_name", None), getattr(entity, "last_name", None)] if x
    ) or getattr(entity, "username", "") or str(peer_id)
    result = msg_json(msg, title)
    result.update({"peer_id": peer_id, "peer_title": title, "source_url": raw})
    return result


async def method_get_media_preview(params: dict[str, Any]):
    account = params["account"]
    client = await get_client(account, params.get("proxy_url"), True)
    peer_id = int(params["peer_id"])
    message_id = int(params["message_id"])
    cache_dir = Path(params["cache_dir"]).expanduser()
    cache_dir.mkdir(parents=True, exist_ok=True)
    if await client.is_bot():
        peer = await client.get_entity(peer_id)
        if getattr(peer, "noforwards", False): return {"path": None}
        msg = next((m for pid, _, m in reversed(list(bot_inboxes.get(account_key(account), ()))) if pid == peer_id and m.id == message_id), None)
    else:
        peer = await client.get_entity(peer_id)
        if getattr(peer, "noforwards", False): return {"path": None}
        msg = await client.get_messages(peer, ids=message_id)
    if not msg or not media_kind(msg):
        return {"path": None}
    target = cache_dir / f"{account_key(account)}_{peer_id}_{message_id}.jpg"
    if target.exists():
        return {"path": str(target)}
    saved = await client.download_media(msg, file=str(target), thumb=-1)
    return {"path": str(saved) if saved else None}


async def method_bot_commands(params: dict[str, Any]):
    client = await get_client(params["account"], params.get("proxy_url"), True)
    if not await client.is_bot():
        raise RuntimeError("Bot commands require a connected bot account")
    lang = str(params.get("lang", "") or "").lower()
    if lang and not re.fullmatch(r"[a-z]{2}", lang):
        raise ValueError("Language must be a two-letter code or empty for default")
    scope = types.BotCommandScopeDefault()
    if "commands" in params:
        rows = params["commands"]
        if not isinstance(rows, list) or len(rows) > 100:
            raise ValueError("Maximum 100 bot commands")
        seen = set()
        commands = []
        for row in rows:
            name = str(row.get("command", "")).strip().lstrip("/")
            description = str(row.get("description", "")).strip()
            if not re.fullmatch(r"[a-z0-9_]{1,32}", name) or name in seen or not 1 <= len(description) <= 256:
                raise ValueError("Invalid or duplicate bot command")
            seen.add(name)
            commands.append(types.BotCommand(command=name, description=description))
        await client(SetBotCommandsRequest(scope=scope, lang_code=lang, commands=commands))
    rows = await client(GetBotCommandsRequest(scope=scope, lang_code=lang))
    return {"commands": [{"command": r.command, "description": r.description} for r in rows], "lang": lang}


METHODS = {
    "login_start": method_login_start,
    "login_bot": method_login_bot,
    "login_code": method_login_code,
    "login_password": method_login_password,
    "check_connection": method_check_connection,
    "forget_account": method_forget_account,
    "account_overview": method_account_overview,
    "bot_commands": method_bot_commands,
    "list_chats": method_list_chats,
    "catalog_page": method_catalog_page,
    "search_page": method_search_page,
    "list_messages": method_list_messages,
    "list_media": method_list_media,
    "search_messages": method_search_messages,
    "global_search": method_global_search,
    "scan_reply_rule": method_scan_reply_rule,
    "test_reply_rule": method_test_reply_rule,
    "send_rule_reply": method_send_rule_reply,
    "archive_page": method_archive_page,
    "resolve_peer": method_resolve_peer,
    "watcher_cursor": method_watcher_cursor,
    "story_page": method_story_page,
    "send_message": method_send_message,
    "scan_media": method_scan_media,
    "resolve_link": method_resolve_link,
    "get_media_preview": method_get_media_preview,
}


async def handle(req: dict[str, Any]):
    request_id = int(req.get("id", 0))
    method = str(req.get("method", ""))
    params = req.get("params") or {}
    try:
        if method == "cancel_request":
            target = int(params.get("request_id", 0))
            task = active_requests.get(target)
            if task is not None and task is not asyncio.current_task():
                task.cancel()
            result = {"cancelled": bool(task), "request_id": target}
        elif method == "download_media":
            result = await method_download_media(params, request_id)
        else:
            fn = METHODS.get(method)
            if not fn:
                raise ValueError(f"Unknown method: {method}")
            result = await fn(params)
        await write({"id": request_id, "ok": True, "result": result})
    except asyncio.CancelledError:
        await write({"id": request_id, "ok": False, "error": "cancelled"})
        raise
    except Exception as exc:
        await write({
            "id": request_id,
            "ok": False,
            "error": str(exc),
            "error_type": type(exc).__name__,
        })


async def main():
    await write({"event": "ready", "version": 1})
    loop = asyncio.get_running_loop()
    tasks: set[asyncio.Task] = set()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        try:
            req = json.loads(line)
        except Exception as exc:
            await write({"id": 0, "ok": False, "error": f"Invalid JSON: {exc}"})
            continue
        task = asyncio.create_task(handle(req))
        request_id = int(req.get("id", 0))
        tasks.add(task)
        active_requests[request_id] = task
        task.add_done_callback(tasks.discard)
        task.add_done_callback(lambda _task, rid=request_id: active_requests.pop(rid, None))
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    for client in clients.values():
        try:
            await client.disconnect()
        except Exception:
            pass


if __name__ == "__main__":
    asyncio.run(main())
