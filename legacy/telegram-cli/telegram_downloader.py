#!/usr/bin/env python3
"""
Telegram Media Downloader CLI Tool

A command-line tool to download media from private Telegram groups/channels
using your account credentials.
"""

import asyncio
import os
import sys
from pathlib import Path

import click
from telethon import TelegramClient
from telethon.errors import SessionPasswordNeededError, ChannelPrivateError, MessageIdInvalidError

from config import get_telegram_client, validate_credentials
from utils import (
    parse_telegram_link, 
    validate_telegram_url, 
    create_download_directory, 
    get_safe_filename,
    format_file_size,
    read_urls_from_file,
    extract_channel_from_url
)

class TelegramDownloader:
    def __init__(self):
        self.client = None
        
    async def initialize_client(self):
        """Initialize and start the Telegram client"""
        try:
            validate_credentials()
            self.client = get_telegram_client()
            await self.client.start()
            
            # Check if we need 2FA
            if not await self.client.is_user_authorized():
                phone = click.prompt('Please enter your phone number (with country code)', type=str)
                await self.client.send_code_request(phone)
                code = click.prompt('Please enter the verification code', type=str)
                
                try:
                    await self.client.sign_in(phone, code)
                except SessionPasswordNeededError:
                    password = click.prompt('Please enter your 2FA password', type=str, hide_input=True)
                    await self.client.sign_in(password=password)
                    
            click.echo(f"✅ Successfully logged in as: {(await self.client.get_me()).first_name}")
            
        except Exception as e:
            click.echo(f"❌ Error initializing client: {str(e)}", err=True)
            raise
    
    async def download_all_media_from_channel(self, channel_identifier, download_path, limit=None):
        """Download all media from a channel/group"""
        try:
            # Get the channel/group entity
            if isinstance(channel_identifier, int):
                if channel_identifier > 0:
                    entity_id = -1000000000000 - channel_identifier
                else:
                    entity_id = channel_identifier
                entity = await self.client.get_entity(entity_id)
            else:
                try:
                    entity = await self.client.get_entity(channel_identifier)
                except ValueError:
                    entity = await self.client.get_entity(f"@{channel_identifier}")
            
            click.echo(f"📡 Accessing: {entity.title}")
            click.echo(f"🔍 Searching for media messages...")
            
            media_count = 0
            downloaded_count = 0
            skipped_count = 0
            
            # Iterate through messages and download media
            async for message in self.client.iter_messages(entity, limit=limit):
                if message.media:
                    media_count += 1
                    click.echo(f"\n📝 Message {message.id}: Found media")
                    
                    success = await self.download_media_from_single_message(
                        message, download_path, entity.title
                    )
                    
                    if success:
                        downloaded_count += 1
                    else:
                        skipped_count += 1
            
            click.echo(f"\n📊 Summary:")
            click.echo(f"   📱 Total media found: {media_count}")
            click.echo(f"   ✅ Successfully downloaded: {downloaded_count}")
            click.echo(f"   ⏭️  Skipped: {skipped_count}")
            
            return downloaded_count > 0
            
        except Exception as e:
            click.echo(f"❌ Error downloading from channel: {str(e)}", err=True)
            return False
    
    async def download_media_from_single_message(self, message, download_path, channel_title=""):
        """Download media from a single message object"""
        try:
            message_id = message.id
            
            # Get media info
            if hasattr(message.media, 'document'):
                media = message.media.document
                if hasattr(media, 'attributes'):
                    for attr in media.attributes:
                        if hasattr(attr, 'file_name'):
                            filename = attr.file_name
                            break
                    else:
                        filename = f"document_{message_id}.{media.mime_type.split('/')[-1] if media.mime_type else 'bin'}"
                else:
                    filename = f"document_{message_id}"
                    
                file_size = media.size
                
            elif hasattr(message.media, 'photo'):
                filename = f"photo_{message_id}.jpg"
                file_size = sum(size.size for size in message.media.photo.sizes if hasattr(size, 'size'))
                
            else:
                filename = f"media_{message_id}"
                file_size = 0
            
            # Make filename safe and add channel prefix
            safe_filename = get_safe_filename(filename)
            if channel_title:
                # Create subfolder for channel
                channel_folder = get_safe_filename(channel_title)
                channel_path = download_path / channel_folder
                channel_path.mkdir(exist_ok=True)
                file_path = channel_path / safe_filename
            else:
                file_path = download_path / safe_filename
            
            # Check if file already exists
            if file_path.exists():
                click.echo(f"   ⏭️  Already exists: {safe_filename}")
                return True
            
            click.echo(f"   ⬇️  Downloading: {safe_filename}")
            if file_size > 0:
                click.echo(f"   📁 Size: {format_file_size(file_size)}")
            
            # Download with progress
            def progress_callback(current, total):
                percentage = (current / total) * 100 if total > 0 else 0
                click.echo(f"\r   📥 Progress: {percentage:.1f}%", nl=False)
            
            await self.client.download_media(
                message.media, 
                file=str(file_path),
                progress_callback=progress_callback
            )
            
            click.echo(f"\n   ✅ Downloaded: {safe_filename}")
            return True
            
        except Exception as e:
            click.echo(f"   ❌ Error downloading: {str(e)}")
            return False

    async def download_media_from_message(self, channel_identifier, message_id, download_path):
        """Download media from a specific message"""
        try:
            # Get the channel/group entity
            # Handle both numeric IDs (private channels) and usernames (public channels)
            try:
                if isinstance(channel_identifier, int):
                    # For private channels with numeric ID
                    # Convert to the proper format for private channels
                    # Telegram uses -100 prefix for supergroups/channels
                    if channel_identifier > 0:
                        entity_id = -1000000000000 - channel_identifier
                    else:
                        entity_id = channel_identifier
                    entity = await self.client.get_entity(entity_id)
                else:
                    # For public channels with username
                    try:
                        entity = await self.client.get_entity(channel_identifier)
                    except ValueError:
                        # Try with @ prefix
                        entity = await self.client.get_entity(f"@{channel_identifier}")
            except Exception as e:
                click.echo(f"❌ Cannot access channel/group: {str(e)}", err=True)
                return False
            
            click.echo(f"📡 Accessing: {entity.title}")
            
            # Get the specific message
            message = await self.client.get_messages(entity, ids=message_id)
            
            if not message:
                click.echo(f"❌ Message {message_id} not found", err=True)
                return False
                
            # Check if message has media
            if not message.media:
                click.echo(f"❌ Message {message_id} contains no media", err=True)
                return False
            
            # Get media info
            if hasattr(message.media, 'document'):
                media = message.media.document
                if hasattr(media, 'attributes'):
                    for attr in media.attributes:
                        if hasattr(attr, 'file_name'):
                            filename = attr.file_name
                            break
                    else:
                        filename = f"document_{message_id}.{media.mime_type.split('/')[-1] if media.mime_type else 'bin'}"
                else:
                    filename = f"document_{message_id}"
                    
                file_size = media.size
                
            elif hasattr(message.media, 'photo'):
                filename = f"photo_{message_id}.jpg"
                file_size = sum(size.size for size in message.media.photo.sizes if hasattr(size, 'size'))
                
            else:
                filename = f"media_{message_id}"
                file_size = 0
            
            # Make filename safe
            safe_filename = get_safe_filename(filename)
            file_path = download_path / safe_filename
            
            # Check if file already exists
            if file_path.exists():
                if not click.confirm(f"File {safe_filename} already exists. Overwrite?"):
                    click.echo("⏭️  Skipping download")
                    return True
            
            click.echo(f"⬇️  Downloading: {safe_filename}")
            if file_size > 0:
                click.echo(f"📁 File size: {format_file_size(file_size)}")
            
            # Download with progress
            def progress_callback(current, total):
                percentage = (current / total) * 100 if total > 0 else 0
                click.echo(f"\r📥 Progress: {percentage:.1f}% ({format_file_size(current)}/{format_file_size(total)})", nl=False)
            
            await self.client.download_media(
                message.media, 
                file=str(file_path),
                progress_callback=progress_callback
            )
            
            click.echo(f"\n✅ Successfully downloaded: {safe_filename}")
            click.echo(f"💾 Saved to: {file_path}")
            return True
            
        except ChannelPrivateError:
            click.echo(f"❌ Cannot access private channel/group. Make sure you're a member", err=True)
            return False
        except MessageIdInvalidError:
            click.echo(f"❌ Invalid message ID: {message_id}", err=True)
            return False
        except Exception as e:
            click.echo(f"❌ Error downloading media: {str(e)}", err=True)
            return False
    
    async def close(self):
        """Close the client connection"""
        if self.client:
            await self.client.disconnect()

@click.command()
@click.argument('url', type=str, required=False)
@click.option('--output', '-o', default='downloads', help='Output directory for downloaded files')
@click.option('--verbose', '-v', is_flag=True, help='Enable verbose output')
@click.option('--all', '-a', is_flag=True, help='Download all media from the channel/group (requires URL)')
@click.option('--file', '-f', type=click.Path(exists=True), help='File containing URLs to download (one per line)')
@click.option('--limit', '-l', type=int, help='Limit number of messages to check when using --all (default: no limit)')
def download(url, output, verbose, all, file, limit):
    """
    Download media from Telegram private groups/channels.
    
    URL: The Telegram message URL (e.g., https://t.me/channel_name/message_id)
    
    Usage modes:
    1. Single download: python telegram_downloader.py download <URL>
    2. Download all from channel: python telegram_downloader.py download <URL> --all
    3. Batch download from file: python telegram_downloader.py download --file links.txt
    """
    click.echo("🚀 Telegram Media Downloader")
    click.echo("=" * 40)
    
    # Validate input
    if not url and not file:
        click.echo("❌ Error: Either provide a URL or use --file option", err=True)
        click.echo("Use --help for usage information")
        sys.exit(1)
    
    if url and file:
        click.echo("❌ Error: Cannot use both URL and --file option simultaneously", err=True)
        sys.exit(1)
    
    if all and file:
        click.echo("❌ Error: Cannot use --all with --file option", err=True)
        sys.exit(1)
    
    if all and not url:
        click.echo("❌ Error: --all flag requires a URL", err=True)
        sys.exit(1)
    
    # Create download directory
    download_path = create_download_directory(output)
    if verbose:
        click.echo(f"📁 Download directory: {download_path.absolute()}")
    
    # Run the download process
    async def run_download():
        downloader = TelegramDownloader()
        try:
            await downloader.initialize_client()
            
            if file:
                # Batch download from file
                return await download_from_file(downloader, file, download_path, verbose)
            elif all:
                # Download all media from channel
                return await download_all_from_channel(downloader, url, download_path, verbose, limit)
            else:
                # Single download
                return await download_single(downloader, url, download_path, verbose)
                
        finally:
            await downloader.close()
    
    try:
        success = asyncio.run(run_download())
        if success:
            click.echo("\n🎉 Download completed successfully!")
        else:
            click.echo("\n💥 Download failed!")
            sys.exit(1)
    except KeyboardInterrupt:
        click.echo("\n⚠️  Download interrupted by user")
        sys.exit(1)
    except Exception as e:
        click.echo(f"\n❌ Unexpected error: {str(e)}", err=True)
        sys.exit(1)

async def download_single(downloader, url, download_path, verbose):
    """Download a single media file"""
    # Validate URL
    if not validate_telegram_url(url):
        click.echo("❌ Invalid Telegram URL format", err=True)
        click.echo("Expected format: https://t.me/channel_name/message_id")
        return False
    
    # Parse URL
    try:
        channel_identifier, message_id = parse_telegram_link(url)
        if verbose:
            if isinstance(channel_identifier, int):
                click.echo(f"📋 Channel/Group ID: {channel_identifier}")
            else:
                click.echo(f"📋 Channel/Group: {channel_identifier}")
            click.echo(f"📋 Message ID: {message_id}")
    except ValueError as e:
        click.echo(f"❌ Error parsing URL: {str(e)}", err=True)
        return False
    
    return await downloader.download_media_from_message(
        channel_identifier, message_id, download_path
    )

async def download_all_from_channel(downloader, url, download_path, verbose, limit):
    """Download all media from a channel"""
    # Validate URL
    if not validate_telegram_url(url):
        click.echo("❌ Invalid Telegram URL format", err=True)
        return False
    
    # Extract channel identifier
    channel_identifier = extract_channel_from_url(url)
    if not channel_identifier:
        click.echo("❌ Could not extract channel information from URL", err=True)
        return False
    
    if verbose:
        if isinstance(channel_identifier, int):
            click.echo(f"📋 Channel/Group ID: {channel_identifier}")
        else:
            click.echo(f"📋 Channel/Group: {channel_identifier}")
        if limit:
            click.echo(f"📋 Limit: {limit} messages")
    
    return await downloader.download_all_media_from_channel(
        channel_identifier, download_path, limit
    )

async def download_from_file(downloader, file_path, download_path, verbose):
    """Download multiple files from a URL list"""
    try:
        urls = read_urls_from_file(file_path)
        if not urls:
            click.echo("❌ No valid URLs found in file", err=True)
            return False
        
        click.echo(f"📄 Found {len(urls)} URLs in file")
        
        success_count = 0
        failed_count = 0
        
        for i, url in enumerate(urls, 1):
            click.echo(f"\n🔄 Processing URL {i}/{len(urls)}: {url}")
            
            try:
                success = await download_single(downloader, url, download_path, verbose)
                if success:
                    success_count += 1
                else:
                    failed_count += 1
            except Exception as e:
                click.echo(f"❌ Error processing URL: {str(e)}")
                failed_count += 1
        
        click.echo(f"\n📊 Batch Summary:")
        click.echo(f"   ✅ Successfully downloaded: {success_count}")
        click.echo(f"   ❌ Failed: {failed_count}")
        
        return success_count > 0
        
    except Exception as e:
        click.echo(f"❌ Error reading file: {str(e)}", err=True)
        return False

@click.group()
def cli():
    """Telegram Media Downloader CLI Tool"""
    pass

@cli.command()
def auth():
    """Test authentication with Telegram"""
    click.echo("🔐 Testing Telegram Authentication")
    click.echo("=" * 40)
    
    async def test_auth():
        downloader = TelegramDownloader()
        try:
            await downloader.initialize_client()
            me = await downloader.client.get_me()
            click.echo(f"✅ Authentication successful!")
            click.echo(f"👤 Logged in as: {me.first_name} {me.last_name or ''}")
            click.echo(f"📞 Phone: {me.phone}")
            click.echo(f"🆔 User ID: {me.id}")
        finally:
            await downloader.close()
    
    try:
        asyncio.run(test_auth())
    except Exception as e:
        click.echo(f"❌ Authentication failed: {str(e)}", err=True)
        sys.exit(1)

# Add download command to the CLI group
cli.add_command(download)

if __name__ == '__main__':
    cli()
