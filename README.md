# Photo Drop

A small, password-protected website for transferring photos and videos from a phone, tablet, or computer to a drive attached to your Coolify server. Files are streamed to disk and organized into dated folders. Its private, paginated library lets people browse, preview, and download individual uploads; it does not create public share links.

## Deploy with Coolify

1. Make sure the Seagate drive is mounted on the laptop, and note its **actual mount path**. The drive should mount automatically after a reboot.
2. On the mounted drive, create a dedicated folder such as `PhotoDrop`, then create a `.photo-drop-storage` file inside it. This marker is intentional: if Coolify mounts the wrong path or the drive is missing, the app refuses to start rather than filling the laptop's internal disk.
3. In Coolify, create an application from this repository and select **Dockerfile** as the build pack.
4. Add a **host path / bind mount** from the drive folder you created to `/data` in the container. Do not use a regular Docker volume; it would store files somewhere other than the Seagate drive.
5. Set the application environment variable `UPLOAD_PASSWORD` to a unique, hard-to-guess password of at least 16 characters. Keep it private.
6. Expose container port `3000`, deploy, and use the HTTPS URL provided by Coolify. No other environment variables are required.

The app runs as container user `node` (UID 1000). Ensure the mounted folder and marker are writable by UID 1000, or adjust ownership/permissions on the host. For example, on a Linux server, after confirming the path is the mounted drive:

```sh
sudo mkdir -p /path/to/drive/PhotoDrop
sudo touch /path/to/drive/PhotoDrop/.photo-drop-storage
sudo chown -R 1000:1000 /path/to/drive/PhotoDrop
```

Replace `/path/to/drive/PhotoDrop` with the real path on the server. Do not run these commands against a path until you have confirmed the Seagate drive is mounted there.

If the drive uses exFAT or NTFS, the filesystem may ignore `chown`; configure its mount options so the folder is writable by UID/GID 1000 instead.

## Use

Open the Coolify HTTPS address on any device and sign in with the configured password. Use the **Upload** page to send photos/videos, and the **Library** page (also available at `/gallery`) to browse uploads. Uploads are limited to 20 GB per file and 100 files per request. Your browser shows transfer progress; the app reports success only after the server has saved the files. The library displays JPEG, PNG, GIF, WebP, AVIF, BMP, HEIC, HEIF, MP4, MOV, M4V, and WebM uploads in pages of 48, grouped by month. Open an item to view it, navigate between loaded items, or download it using its original base filename. Hover over a video on desktop for a muted preview.

Files are stored unencrypted in dated folders under the mounted drive, with their original filenames plus a unique suffix. The app has a single shared password and does not provide user accounts. Keep it private and use HTTPS. The password can be changed in Coolify; changing it invalidates existing sessions after the app restarts.

## Local Docker run

Create a folder on a mounted drive and its marker as above, then run:

```sh
docker build -t photo-drop .
docker run --rm -p 3000:3000 \
  -e UPLOAD_PASSWORD='replace-with-a-unique-password-of-at-least-16-chars' \
  -v /path/to/drive/PhotoDrop:/data \
  photo-drop
```
