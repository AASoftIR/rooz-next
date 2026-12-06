#!/usr/bin/env python3
"""Execute actual worker logic against synthetic API responses, never real accounts.
CI --require-telethon additionally imports actual Telethon and checks TL symbols.
"""
import ast, asyncio, hashlib, re, sys
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
import regex as safe_regex

root=Path(__file__).resolve().parents[1]
source=(root/'src-tauri/python/telegram_worker.py').read_text()
try:
    from telethon import types, utils
    from telethon.tl.functions import stories
    from telethon.tl.functions.messages import SendMessageRequest
    from telethon.errors import RandomIdDuplicateError
    import importlib.util
    spec=importlib.util.spec_from_file_location('omniget_tg_test',root/'src-tauri/python/telegram_worker.py')
    worker=importlib.util.module_from_spec(spec); spec.loader.exec_module(worker)
    ns=worker.__dict__
    for sym in ['GetPeerStoriesRequest','GetPinnedStoriesRequest','GetStoriesByIDRequest']: assert hasattr(stories,sym),sym
    real=True
except ImportError:
    if '--require-telethon' in sys.argv: raise
    real=False
    def cls(name): return type(name,(),{'__init__':lambda self,**kw:self.__dict__.update(kw)})
    names=['Document','Photo','MessageMediaDocument','MessageMediaPhoto','MessageMediaPaidMedia','MessageExtendedMedia','MessageExtendedMediaPreview','StoryItem','User','DocumentAttributeAudio','DocumentAttributeAnimated','DocumentAttributeFilename','DocumentAttributeSticker','InputReplyToMessage','InputMessagesFilterVoice','InputMessagesFilterGif','InputMessagesFilterDocument','InputMessagesFilterVideo']
    types=NS(**{n:cls(n) for n in names});stories=NS(**{n:cls(n) for n in ['GetPeerStoriesRequest','GetPinnedStoriesRequest','GetStoriesByIDRequest']})
    SendMessageRequest=cls('SendMessageRequest');RandomIdDuplicateError=type('RandomIdDuplicateError',(Exception,),{})
    utils=NS(get_peer_id=lambda e:e.id)
    names_to_load={'account_key','media_kind','media_name','media_size','msg_json','media_wrapper','media_identity','archive_assets','method_archive_page','method_story_page','resolve_download_media','rule_matches','method_test_reply_rule','reply_candidate','method_scan_reply_rule','method_send_rule_reply','history_stream','method_list_chats','method_list_media','method_scan_media','method_watcher_cursor','method_resolve_peer','method_forget_account','peer_title_cached','catalog_dialog','catalog_rows','search_message_row','global_rows','incremental_page','method_catalog_page','method_search_page'}
    ns=dict(types=types,utils=utils,stories=stories,SendMessageRequest=SendMessageRequest,RandomIdDuplicateError=RandomIdDuplicateError,SimpleNamespace=NS,datetime=datetime,timezone=timezone,re=re,safe_regex=safe_regex,hashlib=hashlib,Any=object,asyncio=asyncio,bot_inboxes={},bot_dropped={},bot_clients=set(),clients={},client_locks={},client_proxy_urls={},login_state={},search_sessions={},search_locks={})
    for name in names: ns[name]=getattr(types,name)
    tree=ast.parse(source);exec(compile(ast.Module(body=[n for n in tree.body if getattr(n,'name',None) in names_to_load],type_ignores=[]),'<actual worker functions>','exec'),ns)

def obj(name,**kwargs):
    typ=getattr(types,name)
    if not real:return typ(**kwargs)
    m=MagicMock(spec=typ);m.__class__=typ
    for k,v in kwargs.items():setattr(m,k,v)
    return m

NOW=1700000000; account={'id':'test-local'}
peer=obj('User',id=77,first_name='Test',last_name=None,title=None,username='tester',noforwards=False,bot=False)
doc=obj('Document',id=100,mime_type='video/mp4',size=123,attributes=[])
photo=obj('Photo',id=101,sizes=[])
video=obj('MessageMediaDocument',document=doc)
pic=obj('MessageMediaPhoto',photo=photo)
paid=obj('MessageMediaPaidMedia',stars_amount=25,extended_media=[obj('MessageExtendedMediaPreview'),obj('MessageExtendedMedia',media=video),obj('MessageExtendedMedia',media=pic)])
def msg(i,media=None,text='hello',when=NOW+1,out=False,protected=False,sender=peer):
    return NS(id=i,media=media,message=text,date=datetime.fromtimestamp(when,timezone.utc),sender=sender,sender_id=77,out=out,reply_to_msg_id=0,noforwards=protected,action=None)
def story(i,media,protected=False):return obj('StoryItem',id=i,media=media,date=datetime.fromtimestamp(NOW,timezone.utc),caption='story',noforwards=protected)
async def iterator(rows):
    for r in rows:yield r

class Client:
    def __init__(self,rows=(),bot=False):self.rows=list(rows);self.bot=bot;self.peer=peer;self.sent=[];self.calls=[];self.stories=[story(9,video),story(8,pic,True)];self.error=False
    async def is_bot(self):return self.bot
    async def get_entity(self,pid):return self.peer
    async def get_input_entity(self,pid):
        if real:return types.InputPeerUser(user_id=77,access_hash=1)
        return pid
    async def get_messages(self,pid,ids=None,limit=1,**kw):
        if self.bot:raise AssertionError('bot history must not be called')
        if ids is not None:return next((m for m in self.rows if m.id==ids),None)
        return sorted(self.rows,key=lambda x:x.id,reverse=True)[:limit]
    def iter_dialogs(self,limit=100):
        if self.bot:raise AssertionError('bot dialogs must not be called')
        return iterator([NS(id=77,entity=self.peer,is_user=True)])
    def iter_messages(self,entity,**kw):
        if self.bot:raise AssertionError('bot history must not be called')
        async def run():
            if self.error:raise ConnectionError('simulated scan error')
            rows=[m for m in self.rows if m.id>kw.get('min_id',0) and (not kw.get('offset_id') or m.id<kw['offset_id'])]
            if kw.get('offset_date'):rows=[m for m in rows if m.date>kw['offset_date']]
            for m in sorted(rows,key=lambda x:x.id,reverse=not kw.get('reverse',False))[:kw.get('limit',100)]:yield m
        return run()
    async def __call__(self,req):
        self.calls.append(req)
        if isinstance(req,stories.GetPeerStoriesRequest):return NS(stories=NS(stories=self.stories))
        if isinstance(req,stories.GetPinnedStoriesRequest):return NS(stories=self.stories)
        if isinstance(req,stories.GetStoriesByIDRequest):return NS(stories=[x for x in self.stories if x.id in req.id])
        if isinstance(req,SendMessageRequest):self.sent.append(req);return NS()
        raise AssertionError(type(req))
    async def disconnect(self):self.disconnected=True

def use(client):
    async def get(*args,**kwargs):return client
    ns['get_client']=get

async def reject(awaitable,contains):
    try:await awaitable
    except (ValueError,RuntimeError) as exc:assert contains.lower() in str(exc).lower(),str(exc)
    else:raise AssertionError('accepted forbidden or invalid input')

async def main():
    normal=msg(1,video);locked=msg(2,paid);protected=msg(3,video,protected=True);text=msg(4)
    assert ns['media_kind'](text) is None and ns['media_kind'](locked) is None
    r=ns['archive_assets'](locked);assert [(x['asset_index'],x['state']) for x in r]==[(0,'locked'),(1,'available'),(2,'available')];assert r[1]['media_size']==123 and r[1]['media_id']=='100'
    assert ns['archive_assets'](protected)[0]['state']=='protected'
    c=Client([normal,locked,protected,text]);use(c)
    params={'account':account,'peer_id':77,'limit':2}
    page=await ns['method_archive_page'](params);assert page['scanned']==2 and page['next_offset_id']==3 and page['has_more'];assert len(page['items'])==1
    page=await ns['method_archive_page']({**params,'offset_id':3});assert page['next_offset_id']==1 and len(page['items'])==4
    assert (await ns['resolve_download_media'](c,77,2,'message',1,account)).media is video
    assert (await ns['resolve_download_media'](c,77,2,'message',2,account)).media is pic
    await reject(ns['resolve_download_media'](c,77,2,'message',0,account),'locked')
    await reject(ns['resolve_download_media'](c,77,2,'message',1,account,'999'),'identity changed')
    await reject(ns['resolve_download_media'](c,77,2,'message',-1,account),'choose')
    await reject(ns['resolve_download_media'](c,77,3,'message',-1,account),'restricts')
    await reject(ns['resolve_download_media'](c,77,1,'message',1,account),'changed')
    c.peer.noforwards=True;await reject(ns['method_archive_page'](params),'restricts');await reject(ns['resolve_download_media'](c,77,1,'message',-1,account),'restricts');c.peer.noforwards=False
    for mode in ['active','pinned']:
        r=await ns['method_story_page']({**params,'mode':mode});assert [x['state'] for x in r['items']]==['available','protected'] and r['items'][0]['source_kind']=='story'
    assert (await ns['resolve_download_media'](c,77,9,'story',-1,account)).media is video
    await reject(ns['resolve_download_media'](c,77,8,'story',-1,account),'restricts');await reject(ns['resolve_download_media'](c,77,99,'story',-1,account),'unavailable')
    # Actual scanner: cursor before match, retry same candidate on failure, then advance on explicit ACK.
    c=Client([msg(1,text='match',when=NOW-1),msg(2,text='skip'),msg(3,text='match'),msg(4,text='match'),msg(5,text='match',out=True),msg(6,text='match',sender=NS(bot=True))]);use(c)
    rule={'account':account,'peer_id':77,'only_private':True,'match_mode':'equals','pattern':'match','created_at':NOW,'cursor':{}}
    r=await ns['method_scan_reply_rule'](rule);assert [x['id'] for x in r['items']]==[3] and r['cursor']['77']==2
    retry=await ns['method_scan_reply_rule']({**rule,'cursor':r['cursor']});assert retry['items'][0]['id']==3
    r=await ns['method_scan_reply_rule']({**rule,'cursor':{'77':3}});assert r['items'][0]['id']==4 and r['cursor']['77']==3
    r=await ns['method_scan_reply_rule']({**rule,'cursor':{'77':4}});assert not r['items'] and r['cursor']['77']==6
    c.error=True;r=await ns['method_scan_reply_rule']({**rule,'cursor':{'77':3}});assert r['errors'] and r['cursor']['77']==3;c.error=False
    r=await ns['method_test_reply_rule']({'text':'{sender}','pattern':'{sender}','match_mode':'equals','response_text':'{message} / {sender}'});assert r=={'matched':True,'response':'{sender} / Sample sender','sends_message':False}
    await reject(ns['method_test_reply_rule']({'text':'a','pattern':'[','match_mode':'regex'}),'invalid')
    send={'account':account,'rule_id':'rule','peer_id':77,'reply_to':3,'text':'reply'}
    await ns['method_send_rule_reply'](send);await ns['method_send_rule_reply'](send);assert c.sent[-1].random_id==c.sent[-2].random_id
    await ns['method_send_rule_reply']({**send,'reply_to':4});assert c.sent[-1].random_id!=c.sent[-2].random_id
    # Bot mode must never call history or dialog methods.
    c=Client(bot=True);use(c);ns['bot_inboxes'][account['id']]=deque([(77,True,msg(2,video,text='match')),(77,True,msg(3,pic,text='match')),(88,False,msg(4,text='match'))])
    r=await ns['method_scan_reply_rule']({**rule,'peer_id':0,'cursor':{}});assert r['mode']=='live_bot' and [x['id'] for x in r['items']]==[2]
    r=await ns['method_scan_reply_rule']({**rule,'cursor':{'77':2}});assert r['items'][0]['id']==3
    r=await ns['method_list_chats']({'account':account,'query':'','limit':100});assert r['live_only'] and len(r['items'])==2
    r=await ns['method_list_media']({'account':account,'peer_id':77});assert [x['id'] for x in r['items']]==[3,2]
    r=await ns['method_scan_media']({'account':account,'peer_id':77,'min_id':2});assert [x['id'] for x in r['items']]==[3]
    r=await ns['method_watcher_cursor']({'account':account,'peer_id':77});assert r['max_id']==3
    assert (await ns['resolve_download_media'](c,77,2,'message',-1,account)).media is video
    await reject(ns['method_archive_page'](params),'user account');await reject(ns['method_story_page'](params),'user account')
    # Bot search must not call history, and never confuse identical message IDs across chats.
    bpage=await ns['method_search_page']({'account':account,'scan_id':'bot-search','query':'match','scope':'all','limit':2})
    assert bpage['live_only'] and len(bpage['items'])==2
    bnext=await ns['method_search_page']({'account':account,'scan_id':'bot-search','query':'match','scope':'all','limit':2,'offset':2})
    assert len(bnext['items'])==1 and not bnext['has_more']
    await reject(ns['method_search_page']({'account':account,'scan_id':'bot-saved','query':'match','scope':'saved'}),'no Saved Messages')
    # Large account: no 800/1500 dialog ceiling and no repeated full account scan.
    class CatalogClient(Client):
        def __init__(self):super().__init__();self.catalog_calls=0;self.yielded=0;self.search_calls=0
        def iter_dialogs(self,limit=None):
            assert limit is None;self.catalog_calls+=1
            async def run():
                for i in range(1805):
                    self.yielded+=1
                    yield NS(id=i+100,title=f'Chat {i}',name=f'Chat {i}',entity=NS(username=f'chat{i}'),unread_count=0,pinned=False,archived=i==1804,is_user=True,is_group=False,is_channel=False,date=None)
            return run()
        def iter_messages(self,entity,**kw):
            assert entity is None and kw['search']=='needle' and kw['limit'] is None
            self.search_calls+=1
            async def run():
                for i in range(85):
                    m=msg(i+1,paid if i==84 else None,text='needle');m.chat_id=77 if i%2 else 88;m.chat=peer
                    async def no_rpc():raise AssertionError('per-result get_chat RPC')
                    m.get_chat=no_rpc
                    yield m
            return run()
    large=CatalogClient();use(large)
    args={'account':account,'scan_id':'large-catalog','limit':60}
    r=await ns['method_catalog_page'](args);assert len(r['items'])==60 and large.yielded==60
    replay=await ns['method_catalog_page'](args);assert replay==r and large.yielded==60
    rows=r['items'][:]
    while r['has_more']:
        r=await ns['method_catalog_page']({**args,'offset':r['next_offset']});rows.extend(r['items'])
    assert len(rows)==1805 and rows[-1]['archived'] and large.catalog_calls==1
    await reject(ns['method_catalog_page']({**args,'scan_id':'stale','offset':60}),'expired')
    r=await ns['method_catalog_page']({**args,'scan_id':'refresh'});assert len(r['items'])==60 and large.catalog_calls==2
    args={'account':account,'scan_id':'global','query':'needle','scope':'all','limit':40};r=await ns['method_search_page'](args);assert len(r['items'])==40
    r=await ns['method_search_page']({**args,'offset':40});assert len(r['items'])==40
    r=await ns['method_search_page']({**args,'offset':80});assert len(r['items'])==5 and not r['has_more'] and large.search_calls==1
    assert r['items'][-1]['paid_available']==2 and r['items'][-1]['paid_locked']==1
    c2=Client([locked]);use(c2);r=await ns['method_archive_page']({**params,'message_id':2});assert r['scanned']==1 and not r['has_more'] and len(r['items'])==3
    use(c)
    print('Telegram search: 1805 dialogs, replay/refresh/cursor, 85 global results without N+1 calls, bot live search, paid single-post inspection PASS')
    ns['clients'][account['id']]=c;await ns['method_forget_account']({'account':account});assert c.disconnected and account['id'] not in ns['bot_inboxes']
    print('Telegram operations: archive pagination, paid/protected gating, stories, responder ACK/retry, regex, bot inbox/watchers, account cleanup PASS ('+('real Telethon import' if real else 'mock TL types')+')')

asyncio.run(main())
