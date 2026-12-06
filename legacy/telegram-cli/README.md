# Telegram Media Downloader

A CLI tool to download media from private Telegram groups/channels using your account credentials.

## Features

- Download media from private Telegram groups/channels
- Support for various media types (photos, videos, documents)
- Progress tracking during downloads
- Safe filename handling
- Authentication test command
- Verbose output option

## Prerequisites

1. Telegram API credentials (api_id and api_hash)
2. Python 3.7 or higher
3. Access to the private group/channel you want to download from

## Setup

1. **Get Telegram API Credentials:**

   - Go to https://my.telegram.org/auth
   - Log in with your phone number
   - Go to "API Development Tools"
   - Create a new application and get your `api_id` and `api_hash`

2. **Configure Environment Variables:**
   Your `.env` file should contain:

   ```
   api_id = YOUR_API_ID
   api_hash = "YOUR_API_HASH"
   ```

3. **Install Dependencies:**
   ```bash
   pip install -r requirements.txt
   ```

## Usage

### Download Single Media

```bash
python telegram_downloader.py download <TELEGRAM_URL>
```

### Download All Media from Channel/Group

```bash
python telegram_downloader.py download <TELEGRAM_URL> --all
```

### Batch Download from File

```bash
python telegram_downloader.py download --file links.txt
```

**Examples:**

```bash
# Download single media from a public channel
python telegram_downloader.py download https://t.me/channel_name/123

# Download single media from a private channel
python telegram_downloader.py download https://t.me/c/2383256839/150

# Download ALL media from a private channel
python telegram_downloader.py download https://t.me/c/2383256839/150 --all

# Download ALL media with a limit of 50 messages
python telegram_downloader.py download https://t.me/c/2383256839/150 --all --limit 50

# Download from a list of URLs in a file
python telegram_downloader.py download --file links.txt

# Download to a specific directory
python telegram_downloader.py download https://t.me/c/2383256839/150 --output ./my_downloads

# Verbose output
python telegram_downloader.py download https://t.me/c/2383256839/150 --verbose
```

### Test Authentication

```bash
python telegram_downloader.py auth
```

### Command Options

- `--output`, `-o`: Specify output directory (default: `downloads`)
- `--verbose`, `-v`: Enable verbose output
- `--all`, `-a`: Download all media from the channel/group (requires URL)
- `--file`, `-f`: File containing URLs to download (one per line)
- `--limit`, `-l`: Limit number of messages to check when using --all
- `--help`: Show help message

## Supported URL Formats

- `https://t.me/channel_name/message_id` (public channels)
- `https://t.me/c/channel_id/message_id` (private channels)
- `https://telegram.me/channel_name/message_id`
- `https://telegram.dog/channel_name/message_id`

## First Run

On the first run, you'll be prompted to:

1. Enter your phone number (with country code, e.g., +1234567890)
2. Enter the verification code sent to your Telegram app
3. If you have 2FA enabled, enter your password

The session will be saved for future use.

## File Structure

```
telegram/
├── .env                    # Environment variables
├── requirements.txt        # Python dependencies
├── config.py              # Configuration management
├── utils.py               # Utility functions
├── telegram_downloader.py # Main CLI application
└── downloads/             # Downloaded files (created automatically)
```

## Supported Media Types

- Photos
- Videos
- Documents
- Audio files
- Voice messages
- Video notes
- Stickers

## Notes

- You must be a member of the private group/channel to download media
- Large files may take time to download depending on your internet connection
- The tool respects Telegram's rate limits
- Downloaded files are saved with safe filenames (invalid characters are replaced)

## Troubleshooting

### Common Issues

1. **"Channel Private Error"**: Make sure you're a member of the private group/channel
2. **"Message ID Invalid"**: Check if the message ID is correct and exists
3. **"Authentication Error"**: Verify your API credentials in the `.env` file

### Error Messages

- `❌ Invalid Telegram URL format`: The URL format is incorrect
- `❌ Cannot access private channel/group`: You're not a member or the channel doesn't exist
- `❌ Message contains no media`: The message doesn't have any downloadable media
- `❌ Authentication failed`: Check your API credentials

## Security

- Keep your `.env` file secure and never share it
- Your session file (`telegram_downloader.session`) contains authentication data - keep it safe
- The tool only downloads media, it doesn't store or transmit your personal data

## Legal Notice

This tool is for personal use only. Respect copyright laws and Telegram's Terms of Service. Only download media you have permission to download.
