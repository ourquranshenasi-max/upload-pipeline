#!/usr/bin/env python3
"""
Tafseer Upload Pipeline — Single Self-Contained Script
======================================================

One file that does everything:
  1. Downloads an audio file from Google Drive
  2. Creates a title image and converts the audio to a video
  3. Uploads the video to YouTube (unlisted) and adds it to a playlist

Usage:
    python tafseer_pipeline.py "GOOGLE_DRIVE_LINK"

Options:
    --playlist ID       YouTube playlist ID (default: your existing playlist)
    --title "Title"     Override the YouTube video title
    --desc "Text"       YouTube video description (default: "Tafseer")
    --keep-audio        Keep the downloaded audio file after conversion
    --keep-video        Keep the generated video file after upload
    --file-id ID        Skip link parsing; provide the Drive file ID directly

Examples:
    python tafseer_pipeline.py "https://drive.google.com/file/d/1abc123XYZ/view"
    python tafseer_pipeline.py --title "My Custom Title" --file-id 1abc123XYZ

Configuration:
    Set environment variables (see .env.example) or just place the credential
    files in the same directory as this script:

      client_secret_346182907504-tlol8pkh7e9jnrfbln3uohjr5rvvn3nt.apps.googleusercontent.com.json
      token_drive.json
      token.json

    Contact the project maintainer to obtain these credential files.
"""

import argparse
import io
import os
import re
import sys
import logging

# Third-party imports
from PIL import Image, ImageDraw, ImageFont
# moviepy 2.x moved modules to top-level; 1.x keeps them under moviepy.editor
try:
    from moviepy import AudioFileClip, ImageClip
except ImportError:
    from moviepy.editor import AudioFileClip, ImageClip
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload, MediaFileUpload
from google_auth_oauthlib.flow import InstalledAppFlow
from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request

# ─── Config ───────────────────────────────────────────────────────────────────

# Base directory: where this script lives
CODE_DIR = os.path.dirname(os.path.abspath(__file__))

# Google API credentials — obtain from the project maintainer
CLIENT_SECRET_FILE = os.environ.get(
    'CLIENT_SECRET_FILE',
    os.path.join(CODE_DIR, 'client_secret_346182907504-tlol8pkh7e9jnrfbln3uohjr5rvvn3nt.apps.googleusercontent.com.json'),
)

# Token files (generated automatically on first auth)
TOKEN_DRIVE = os.environ.get('TOKEN_DRIVE', os.path.join(CODE_DIR, 'token_drive.json'))
TOKEN_YOUTUBE = os.environ.get('TOKEN_YOUTUBE', os.path.join(CODE_DIR, 'token.json'))

# Working directories
AUDIO_DIR = os.environ.get('AUDIO_DIR', os.path.join(os.path.dirname(CODE_DIR), 'audio'))
VIDEO_DIR = os.environ.get('VIDEO_DIR', os.path.join(os.path.dirname(CODE_DIR), 'video'))

# Default YouTube playlist
DEFAULT_PLAYLIST_ID = "PLTq8rPuD_SWWN1lzlPtI-uxq_H8BnURrh"
DEFAULT_DESCRIPTION = 'Tafseer'

# OAuth scopes
DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly']
YOUTUBE_SCOPES = [
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/youtube.force-ssl',
]

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')


# ─── Drive helpers ────────────────────────────────────────────────────────────

def extract_file_id(link):
    """Extract the Google Drive file ID from a share link, open link, or raw ID."""
    # Format: https://drive.google.com/file/d/FILE_ID/view...
    match = re.search(r'/file/d/([a-zA-Z0-9_-]+)', link)
    if match:
        return match.group(1)
    # Format: https://drive.google.com/open?id=FILE_ID
    match = re.search(r'[?&]id=([a-zA-Z0-9_-]+)', link)
    if match:
        return match.group(1)
    # Already a file ID (long alphanumeric string, no slashes)
    stripped = link.strip()
    if re.match(r'^[a-zA-Z0-9_-]+$', stripped) and 20 < len(stripped) < 200:
        return stripped
    raise ValueError(f"Could not extract a Google Drive file ID from: {link}")


def authenticate_drive():
    """Authenticate and return a Google Drive v3 service instance."""
    creds = None
    if os.path.exists(TOKEN_DRIVE):
        creds = Credentials.from_authorized_user_file(TOKEN_DRIVE, DRIVE_SCOPES)

    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            logging.info("Refreshing Drive access token...")
            creds.refresh(Request())
        else:
            logging.info("Initiating new Drive authentication flow...")
            flow = InstalledAppFlow.from_client_secrets_file(CLIENT_SECRET_FILE, scopes=DRIVE_SCOPES)
            creds = flow.run_local_server(port=0)
        with open(TOKEN_DRIVE, 'w') as token:
            token.write(creds.to_json())
        logging.info("Drive credentials saved.")

    return build('drive', 'v3', credentials=creds)


def download_from_drive(drive_service, file_id, filename=None):
    """Download a single file from Google Drive by file ID. Returns the local path."""
    if filename is None:
        metadata = drive_service.files().get(fileId=file_id, fields='name').execute()
        filename = metadata['name']

    os.makedirs(AUDIO_DIR, exist_ok=True)
    filepath = os.path.join(AUDIO_DIR, filename)

    logging.info(f"Downloading '{filename}' from Google Drive...")
    request = drive_service.files().get_media(fileId=file_id)
    with io.FileIO(filepath, 'wb') as fh:
        downloader = MediaIoBaseDownload(fh, request)
        done = False
        while not done:
            status, done = downloader.next_chunk()
            if status:
                logging.info(f"  Download progress: {int(status.progress() * 100)}%")

    logging.info(f"Downloaded to: {filepath}")
    return filepath


# ─── Title image + video conversion helpers ───────────────────────────────────

def create_title_image(audio_filename, output_image_path, width=1920, height=1080):
    """Create an image with title 'Quran Session' and audio filename."""
    img = Image.new('RGB', (width, height), color='black')
    draw = ImageDraw.Draw(img)

    try:
        title_font = ImageFont.truetype("arial.ttf", 80)
        filename_font = ImageFont.truetype("arial.ttf", 60)
    except:
        title_font = ImageFont.load_default()
        filename_font = ImageFont.load_default()

    title = "Quran Session"
    title_bbox = draw.textbbox((0, 0), title, font=title_font)
    title_width = title_bbox[2] - title_bbox[0]
    title_height = title_bbox[3] - title_bbox[1]
    draw.text(((width - title_width) / 2, (height / 2 - title_height - 20)),
              title, font=title_font, fill="white")

    filename = os.path.splitext(audio_filename)[0]
    img.save(output_image_path)
    return output_image_path


def audio_to_video(audio_path, output_video_path, image_path, fps=1):
    """Convert audio to a video using the generated title image."""
    audio_clip = AudioFileClip(audio_path)
    duration = audio_clip.duration

    image_clip = ImageClip(image_path)
    # Support both moviepy 1.x (set_duration/set_audio) and 2.x (with_duration/with_audio)
    image_clip = image_clip.set_duration(duration) if hasattr(image_clip, 'set_duration') \
        else image_clip.with_duration(duration)
    video_clip = image_clip.set_audio(audio_clip) if hasattr(image_clip, 'set_audio') \
        else image_clip.with_audio(audio_clip)

    video_clip.write_videofile(
        output_video_path,
        fps=fps,
        codec='libx264',
        audio_codec='aac',
        threads=4,
        preset='medium',
    )


# ─── YouTube helpers ──────────────────────────────────────────────────────────

def generate_title(filename):
    """Generate a sensible YouTube title from the audio filename."""
    base = os.path.splitext(filename)[0]
    # Replace underscores/hyphens with spaces for readability
    base = re.sub(r'[-_]+', ' ', base).strip()
    # Try to extract a session number if present
    match = re.search(r'Session\s*(\d+)', base, re.IGNORECASE)
    if match:
        return f"Tafseer e Qur'an | Session {match.group(1)}"
    return f"Tafseer e Qur'an | {base}"


def authenticate_youtube(credentials_file=None):
    """Load or refresh YouTube credentials, returning a YouTube API service instance."""
    if credentials_file is None:
        credentials_file = TOKEN_YOUTUBE

    credentials = None

    if os.path.exists(credentials_file):
        credentials = Credentials.from_authorized_user_file(credentials_file, YOUTUBE_SCOPES)

    if not credentials or not credentials.valid:
        if credentials and credentials.expired and credentials.refresh_token:
            logging.info("Refreshing YouTube access token...")
            credentials.refresh(Request())
        else:
            logging.info("Initiating new YouTube authentication flow...")
            flow = InstalledAppFlow.from_client_secrets_file(CLIENT_SECRET_FILE, scopes=YOUTUBE_SCOPES)
            credentials = flow.run_local_server(port=0)

        # Save the credentials for the next run
        with open(credentials_file, 'w') as token:
            token.write(credentials.to_json())
        logging.info("YouTube credentials saved/updated successfully.")

    return build('youtube', 'v3', credentials=credentials)


def upload_to_youtube(video_path, title, description, playlist_id=None):
    """Upload a video to YouTube and optionally add it to a playlist.

    Returns the uploaded video ID, or None on failure.
    """
    youtube = authenticate_youtube()

    logging.info(f"Starting upload for video: {video_path}")
    media_body = MediaFileUpload(video_path, chunksize=-1, resumable=True)

    request = youtube.videos().insert(
        part='snippet,status',
        body={
            'snippet': {
                'title': title,
                'description': description,
                'categoryId': '22',
                'defaultAudioLanguage': 'ur',
                'defaultLanguage': 'ur',
            },
            'status': {
                'privacyStatus': 'unlisted',
                'selfDeclaredMadeForKids': False,
            },
        },
        media_body=media_body,
    )

    response = None
    last_reported_progress = -1

    while response is None:
        try:
            status, response = request.next_chunk()
            if status:
                total_size = media_body.size()
                if total_size > 0:
                    current_progress_bytes = status.resumable_progress
                    percent_uploaded = (current_progress_bytes / total_size) * 100
                    if int(percent_uploaded) > last_reported_progress:
                        logging.info(f"Upload progress: {current_progress_bytes}/{total_size} bytes ({percent_uploaded:.2f}%)")
                        last_reported_progress = int(percent_uploaded)
                else:
                    logging.info(f"Upload progress: {status.resumable_progress} bytes uploaded (total size unknown).")
        except Exception as e:
            logging.error(f"Error during upload: {e}")
            break

    if response:
        video_id = response.get('id')
        logging.info(f"Video uploaded successfully! Video ID: {video_id}")
    else:
        logging.error("Video upload failed or did not complete.")
        return None

    # --- Add video to playlist if playlist_id is provided ---
    if playlist_id:
        logging.info(f"Attempting to add video '{video_id}' to playlist '{playlist_id}'...")
        try:
            playlist_item_response = youtube.playlistItems().insert(
                part='snippet',
                body={
                    'snippet': {
                        'playlistId': playlist_id,
                        'resourceId': {
                            'kind': 'youtube#video',
                            'videoId': video_id,
                        },
                    },
                },
            ).execute()
            logging.info(f"Video '{video_id}' successfully added to playlist '{playlist_id}'. "
                         f"Playlist Item ID: {playlist_item_response['id']}")
        except Exception as e:
            logging.error(f"Failed to add video '{video_id}' to playlist '{playlist_id}': {e}")

    return video_id


# ─── Main pipeline ─────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description='Download audio from Google Drive, convert to video, and upload to YouTube with playlist.',
    )
    parser.add_argument(
        'drive_link',
        nargs='?',
        help='Google Drive share link for the audio file',
    )
    parser.add_argument(
        '--file-id',
        dest='file_id',
        help='Skip link parsing; provide the Drive file ID directly',
    )
    parser.add_argument(
        '--playlist',
        default=DEFAULT_PLAYLIST_ID,
        help='YouTube playlist ID to add the video to (default: your existing playlist)',
    )
    parser.add_argument(
        '--title',
        help='Override the YouTube video title (auto-generated from filename by default)',
    )
    parser.add_argument(
        '--desc',
        default=DEFAULT_DESCRIPTION,
        help='YouTube video description (default: "Tafseer")',
    )
    parser.add_argument(
        '--keep-audio',
        action='store_true',
        help='Keep the downloaded audio file after conversion',
    )
    parser.add_argument(
        '--keep-video',
        action='store_true',
        help='Keep the generated video file after upload',
    )
    args = parser.parse_args()

    if not args.file_id and not args.drive_link:
        parser.error("You must provide either a Google Drive link or --file-id ID")

    # ─── Step 1: Download from Google Drive ───
    logging.info("=" * 60)
    logging.info("Step 1: Download from Google Drive")
    logging.info("=" * 60)

    file_id = args.file_id or extract_file_id(args.drive_link)
    logging.info(f"File ID: {file_id}")

    drive_service = authenticate_drive()
    audio_path = download_from_drive(drive_service, file_id)
    audio_filename = os.path.basename(audio_path)
    logging.info(f"Audio file: {audio_filename}")

    # ─── Check if already a video — skip conversion if so ─────────────────────
    supported_video_extensions = ('.mp4', '.mov', '.avi', '.mkv', '.flv', '.wmv', '.webm')
    is_video = audio_filename.lower().endswith(supported_video_extensions)

    # ─── Step 2: Convert audio to video (or skip if already video) ───
    logging.info("=" * 60)
    logging.info("Step 2: Convert audio to video")
    logging.info("=" * 60)

    os.makedirs(VIDEO_DIR, exist_ok=True)

    if is_video:
        # Downloaded file is already a video — use it directly
        video_filename = f"{os.path.splitext(audio_filename)[0]}_video.mp4"
        video_path = os.path.join(VIDEO_DIR, video_filename)
        # Copy the downloaded video to the output path
        import shutil
        shutil.copy2(audio_path, video_path)
        logging.info(f"Downloaded file is already video — using directly: {video_filename}")
        # No title image or audio conversion needed for existing videos
    else:
        # Original: audio file — create title image and convert
        video_filename = f"{os.path.splitext(audio_filename)[0]}_video.mp4"
        video_path = os.path.join(VIDEO_DIR, video_filename)
        image_path = os.path.join(VIDEO_DIR, f"temp_{os.path.splitext(audio_filename)[0]}.jpg")

        logging.info(f"Creating title image...")
        create_title_image(audio_filename, image_path)

        logging.info(f"Converting audio to video ({video_filename})...")
        audio_to_video(audio_path, video_path, image_path)

        # Clean up the temp image
        if os.path.exists(image_path):
            os.remove(image_path)

    # ─── Step 3: Upload to YouTube + add to playlist ───
    logging.info("=" * 60)
    logging.info("Step 3: Upload to YouTube + add to playlist")
    logging.info("=" * 60)

    title = args.title or generate_title(audio_filename)
    logging.info(f"Title: {title}")
    logging.info(f"Description: {args.desc}")
    logging.info(f"Playlist ID: {args.playlist}")

    video_id = upload_to_youtube(video_path, title, args.desc, playlist_id=args.playlist)

    if not video_id:
        logging.error("Upload failed! Cleaning up intermediate files...")
        for path in [audio_path, video_path]:
            if os.path.exists(path):
                os.remove(path)
        sys.exit(1)

    logging.info(f"Success! Video ID: {video_id}")
    logging.info(f"Watch: https://youtu.be/{video_id}")

    # ─── Cleanup ───
    if not args.keep_audio and os.path.exists(audio_path):
        os.remove(audio_path)
        logging.info(f"Cleaned up: {audio_path}")
    if not args.keep_video and os.path.exists(video_path):
        os.remove(video_path)
        logging.info(f"Cleaned up: {video_path}")

    logging.info("Pipeline complete!")
    return 0


if __name__ == '__main__':
    sys.exit(main())
