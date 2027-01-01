# Tafseer Upload Pipeline

A Python pipeline that:

1. **Downloads** an audio file from a Google Drive share link
2. **Converts** the audio to a video (static "Quran Session" title image + audio)
3. **Uploads** the video to YouTube as unlisted and adds it to a playlist

---

## Prerequisites

- **Python 3.8+**
- **[FFmpeg](https://ffmpeg.org/download.html)** — required by `moviepy` for video encoding
- A **Google account** with access to the project's Google Cloud OAuth credentials

### Installing FFmpeg

| OS | How |
|---|---|
| **Windows** | Download from [ffmpeg.org](https://ffmpeg.org/download.html), add to `PATH`. Or use `winget install ffmpeg`. |
| **macOS** | `brew install ffmpeg` |
| **Linux** | `sudo apt install ffmpeg` (or your distro's package manager) |

---

## Setup

### 1. Clone / download this folder

```bash
cd code_upload
```

### 2. Create and activate a virtual environment

```powershell
# Windows (PowerShell)
python -m venv yt_venv
.\yt_venv\Scripts\activate

# macOS / Linux
python3 -m venv yt_venv
source yt_venv/bin/activate
```

> **Note for Windows PowerShell:** If you see an error about execution being disabled:
> ```powershell
> Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
> .\yt_venv\Scripts\activate
> ```

### 3. Install dependencies

```bash
pip install --upgrade pip
pip install -r requirements.txt
```

---

## Google API Credentials

> **⚠️ This step requires contacting the project maintainer.**

This project uses Google Workspace APIs (Google Drive and YouTube Data API). You **cannot** create your own credentials for this project — you must be granted access to the shared Google Cloud project.

**Contact the maintainer ([your name / Discord / email]) to request:**

1. **`client_secret_*.json`** — Your Google OAuth client secret file. The filename is long and looks like:
   ```
   client_secret_346182907504-tlol8pkh7e9jnrfbln3uohjr5rvvn3nt.apps.googleusercontent.com.json
   ```
2. **`token_drive.json`** — Google Drive API token (for downloading audio)
3. **`token.json`** — YouTube API token (for uploading videos + managing playlists)

### Where to place the credential files

Put all three files in the same directory as `tafseer_pipeline.py` (i.e., inside `code_upload/`).

---

## Environment Variables (optional)

Paths can be overridden with environment variables. If unset, sensible defaults are used
(based on the script's location). See `.env.example` for a template:

| Variable | Purpose | Default |
|---|---|---|
| `CLIENT_SECRET_FILE` | Path to the OAuth client_secret JSON | `client_secret_*.json` in the code dir |
| `TOKEN_DRIVE` | Path to the Drive token JSON | `token_drive.json` in the code dir |
| `TOKEN_YOUTUBE` | Path to the YouTube token JSON | `token.json` in the code dir |
| `AUDIO_DIR` | Where downloaded audio is stored | `../audio` (project root) |
| `VIDEO_DIR` | Where generated videos are stored | `../video` (project root) |

To use them, copy `.env.example` to `.env`, fill in your paths, and install [`python-dotenv`](https://pypi.org/project/python-dotenv/):

```bash
pip install python-dotenv
```

---

## Usage

### Run the full pipeline

**Windows (PowerShell/CMD):**
```powershell
.\run.bat "https://drive.google.com/file/d/1abc123XYZ/view"
```

**macOS / Linux / Git Bash:**
```bash
./run.sh "https://drive.google.com/file/d/1abc123XYZ/view"
```

**Or run the Python script directly (after activating the venv):**
```bash
python tafseer_pipeline.py "GOOGLE_DRIVE_LINK"
```

**Example:**

```bash
python tafseer_pipeline.py "https://drive.google.com/file/d/1abc123XYZ/view?usp=sharing"
```

### Specify a file ID directly (skip link parsing)

```bash
python tafseer_pipeline.py --file-id 1abc123XYZdef456
```

### Override the title or description

```bash
python tafseer_pipeline.py --title "Tafseer e Qur'an | Session 264" "https://drive.google.com/file/d/1abc123XYZ/view"
```

### Add to a different playlist

```bash
python tafseer_pipeline.py --playlist "PLTq8rPuD_SWUq5vc0PfkuqqPsYEFJv-Cb" "https://drive.google.com/file/d/1abc123XYZ/view"
```

### Keep intermediate files

```bash
# Keep the downloaded audio after conversion
python tafseer_pipeline.py --keep-audio "https://drive.google.com/file/d/1abc123XYZ/view"

# Keep the generated video after upload
python tafseer_pipeline.py --keep-video "https://drive.google.com/file/d/1abc123XYZ/view"
```

---

## Web UI (Optional)

For a simple browser-based interface, start the local web server:

```bash
python server.py
```

Then open [http://localhost:8080](http://localhost:8080) in your browser, paste a Google Drive link, and click **Run Pipeline**. The pipeline runs in the background while the browser returns to a ready state, so you can submit another link immediately.

Behind the scenes, `server.py` calls `run.sh`, which activates the venv and runs `tafseer_pipeline.py` as a non-blocking subprocess.

---

## Command-Line Options

| Flag | Required | Default | Description |
|---|---|---|---|
| `drive_link` | *One of `drive_link` / `--file-id` | — | Google Drive share link |
| `--file-id ID` | *One of `drive_link` / `--file-id` | — | Raw Drive file ID (skip link parsing) |
| `--playlist ID` | No | `PLTq8rPuD_SWWN1lzlPtI-uxq_H8BnURrh` | YouTube playlist ID |
| `--title "Text"` | No | Auto-generated | YouTube video title |
| `--desc "Text"` | No | `Tafseer` | YouTube video description |
| `--keep-audio` | No | (off) | Keep downloaded audio after conversion |
| `--keep-video` | No | (off) | Keep generated video after upload |

\* You must provide either a `drive_link` argument or `--file-id`.

---

## How It Works

The pipeline flows through three stages:

1. **Download from Google Drive** — Authenticates with the Drive API (using `token_drive.json`), downloads the audio file to the `audio/` directory.

2. **Convert to video** — Generates a static title image ("Quran Session") using PIL/Pillow and muxes it with the audio using `moviepy`/`ffmpeg`, producing an MP4 in the `video/` directory.

3. **Upload to YouTube** — Authenticates with the YouTube Data API (using `token.json`), uploads the video as **unlisted**, and adds it to the specified playlist.

---

## Troubleshooting

### "Invalid grant" or token errors

Your `client_secret_*.json` and `token_*.json` files may be expired or revoked. Contact the maintainer for fresh copies or to re-authorize.

### FFmpeg not found

`moviepy` requires FFmpeg. See [Installing FFmpeg](#installing-ffmpeg) above.

### Permission denied when creating directories

Ensure your `AUDIO_DIR` and `VIDEO_DIR` paths are writable, or set them via environment variables.

### Upload fails silently

Check that `token.json` has both `youtube.upload` and `youtube.force-ssl` scopes. If not, delete the token and re-authenticate.

---

## File Layout

```
code_upload/
├── tafseer_pipeline.py   # Single self-contained pipeline script (entry point)
├── run.bat               # Windows command-line helper (activate + run)
├── run.sh                # Bash helper (requires Git Bash / WSL / macOS/Linux)
├── server.py             # Minimal HTTP server for the web UI
├── index.html            # Web form for entering a Drive link
├── requirements.txt      # Python dependencies
├── .env.example          # Template for environment variables
├── .gitignore            # Files excluded from version control
└── README.md             # This file
```

---

## License

This project is maintained for the Tafseer e Qur'an initiative. Contact the maintainer for access and usage permissions.
