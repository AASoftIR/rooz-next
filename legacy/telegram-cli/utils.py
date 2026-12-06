import re
import os
from urllib.parse import urlparse
from pathlib import Path

def parse_telegram_link(url):
    """
    Parse a Telegram link and extract channel/group username/ID and message ID
    
    Supported formats:
    - https://t.me/channel_name/message_id (public channels)
    - https://t.me/c/channel_id/message_id (private channels)
    - https://telegram.me/channel_name/message_id
    - https://telegram.dog/channel_name/message_id
    """
    # Remove any trailing parameters
    url = url.split('?')[0]
    
    # Pattern to match private channel URLs (t.me/c/channel_id/message_id)
    private_pattern = r'https?://t\.me/c/(-?\d+)/(\d+)'
    private_match = re.match(private_pattern, url)
    if private_match:
        channel_id = int(private_match.group(1))
        message_id = int(private_match.group(2))
        return channel_id, message_id
    
    # Patterns to match public channel URLs
    public_patterns = [
        r'https?://t\.me/([^/]+)/(\d+)',
        r'https?://telegram\.me/([^/]+)/(\d+)',
        r'https?://telegram\.dog/([^/]+)/(\d+)'
    ]
    
    for pattern in public_patterns:
        match = re.match(pattern, url)
        if match:
            channel_username = match.group(1)
            message_id = int(match.group(2))
            return channel_username, message_id
    
    raise ValueError(f"Invalid Telegram URL format: {url}")

def validate_telegram_url(url):
    """
    Validate if the provided URL is a valid Telegram URL
    """
    try:
        parse_telegram_link(url)
        return True
    except ValueError:
        return False

def create_download_directory(base_path="downloads"):
    """
    Create a downloads directory if it doesn't exist
    """
    download_path = Path(base_path)
    download_path.mkdir(exist_ok=True)
    return download_path

def get_safe_filename(filename):
    """
    Generate a safe filename by removing/replacing invalid characters
    """
    # Remove or replace invalid characters
    invalid_chars = '<>:"/\\|?*'
    for char in invalid_chars:
        filename = filename.replace(char, '_')
    
    # Limit filename length
    if len(filename) > 255:
        name, ext = os.path.splitext(filename)
        filename = name[:255-len(ext)] + ext
    
    return filename

def format_file_size(size_bytes):
    """
    Format file size in human readable format
    """
    if size_bytes == 0:
        return "0B"
    
    size_names = ["B", "KB", "MB", "GB", "TB"]
    import math
    i = int(math.floor(math.log(size_bytes, 1024)))
    p = math.pow(1024, i)
    s = round(size_bytes / p, 2)
    return f"{s} {size_names[i]}"

def read_urls_from_file(file_path):
    """
    Read URLs from a text file, one URL per line
    Ignores empty lines and lines starting with #
    """
    urls = []
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            for line_num, line in enumerate(f, 1):
                line = line.strip()
                # Skip empty lines and comments
                if not line or line.startswith('#'):
                    continue
                    
                if validate_telegram_url(line):
                    urls.append(line)
                else:
                    print(f"⚠️  Warning: Invalid URL at line {line_num}: {line}")
    except FileNotFoundError:
        raise FileNotFoundError(f"File not found: {file_path}")
    except Exception as e:
        raise Exception(f"Error reading file {file_path}: {str(e)}")
    
    return urls

def extract_channel_from_url(url):
    """
    Extract channel identifier from URL for bulk downloading
    Returns the channel identifier without message ID
    """
    try:
        channel_identifier, _ = parse_telegram_link(url)
        return channel_identifier
    except ValueError:
        return None
