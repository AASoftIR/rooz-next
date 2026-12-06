import os
from dotenv import load_dotenv
from telethon import TelegramClient

# Load environment variables
load_dotenv()

# Telegram API credentials
API_ID = int(os.getenv('api_id'))
API_HASH = os.getenv('api_hash')

# Session file name
SESSION_NAME = 'telegram_downloader'

def get_telegram_client():
    """
    Create and return a Telegram client instance
    """
    return TelegramClient(SESSION_NAME, API_ID, API_HASH)

def validate_credentials():
    """
    Validate that API credentials are available
    """
    if not API_ID or not API_HASH:
        raise ValueError("Missing API credentials. Please check your .env file.")
    return True
