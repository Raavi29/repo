# File Cloakroom

A file upload and download web app built with Node.js, Express and SQLite. You hand in a file and get a ticket number. Anyone with the ticket can collect the file from another device, and when its time is up the file is deleted.

![A file handed in, with its ticket](docs/ticket.png)

## What it does

- Upload by choosing a file or dropping it on the counter, with a progress bar
- A 12-character ticket (like `K7QP-4M2X-9TRD`) and a link you can copy
- Keep the file for 1 hour, 1 day, 3 days or 1 week
- Only the browser that uploaded a file can delete it early
- A list of the files you handed in, kept in your own browser
- Works on phones, with a keyboard, and with Hindi file names

## Run it

You need Node.js 22.13 or newer. SQLite is built into Node, so there is no database to install.

```bash
npm install
npm start
```

Open http://localhost:3000. Files and the database go into `data/`, which is not committed.

| Setting (environment variable) | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Set to `0.0.0.0` to let other devices on your network connect |
| `DATA_DIR` | `data` | Where uploads and the database are kept |
| `MAX_FILE_MB` | `50` | Largest single file |
| `MAX_TOTAL_MB` | `2048` | Uploads stop when stored files reach this |

## API

| Request | What it does |
|---|---|
| `POST /upload` | Multipart form with `file` and optional `keepHours` (1, 24, 72, 168). Returns the ticket and a delete token |
| `GET /file/:id` | Name, size, expiry and download count |
| `GET /download/:id` | The file |
| `DELETE /file/:id` | Deletes it. Needs the `X-Delete-Token` header |

```bash
curl -F keepHours=24 -F file=@notes.pdf http://localhost:3000/upload
```

## Security choices

- Tickets come from a cryptographic random generator (about 58 bits), and lookups are rate limited, so they cannot be guessed in practice.
- Files are stored under a random name. The original name is only ever used as text.
- Every download is sent as an attachment with a neutral content type and `nosniff`, so an uploaded web page cannot run on this site.
- Only a SHA-256 hash of the delete token is stored.
- Size limits per file and in total, a strict Content Security Policy, and no inline scripts.

There are no accounts and files are not encrypted or virus scanned, so anyone who has a ticket can read the file. Put it behind HTTPS before using it outside your own network.

## Tests

```bash
npm test
```

13 tests cover the round trip, file names, limits, expiry, deleting and rate limiting.

## Files

```
server.js        starts the server and the clean-up of expired files
src/app.js       routes, limits and error messages
src/store.js     SQLite table and the uploads folder
public/          the web page (plain HTML, CSS and JavaScript)
test/            tests (node:test and supertest)
```
