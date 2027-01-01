# Company library

Use the library to keep all company material in one place: demo decks, company and founder profiles, pitch decks, brochures and videos. Founders keep it up to date, and staff download it when they visit a school or college, or go to a pitch or competition.

**Where:** menu → People → **Company library** (`/library`).

## Who can do what
| Role | Can |
|---|---|
| Owner, org admin (founders) | Add material, upload new versions, edit details, retire and restore, see version history and who downloaded what |
| Every other staff role (teachers, counsellors, accountants, HR, managers, agents and so on) | See the library and download, after confirming an e-mailed code |
| Learners and parents | No access |

Access uses two permissions, `library:read` and `library:manage`. You can change them per role in Settings → Staff & Roles.

## How a download works
1. The employee clicks **Download** and picks where they will use the material: school visit, college visit, pitch or competition, demo class, event, or other. They can add the school, college or event name.
2. A 6-digit code is e-mailed to the address they sign in with. The code works for 10 minutes. Up to 5 codes can be sent per person every 15 minutes, and a code allows 5 wrong tries.
3. When the code matches, the browser saves the file through a link that works once, within 5 minutes. Nobody else can use the link, and the code cannot be reused.
4. The download is recorded with the person, the material, its version, the purpose, the time and the IP address. Founders see this under **Who downloaded** and in each item's **History**.

## Keeping material current
- **New version** replaces the file. Staff always download the latest version, and the old ones stay in the history.
- **Retire** hides an item from staff but keeps its download log. **Restore** brings it back.
- File types accepted:
  - PDF, PowerPoint (ppt, pptx), Word, Excel and images, up to the upload limit (`UPLOAD_MAX_MB`)
  - Videos (mp4, m4v, mov, webm), only when file storage (a bucket) is set up. They go straight to the bucket, up to `VIDEO_MAX_MB`.
- The server checks every file's type from its content, not its name.

## What it needs
- **E-mail (SMTP):** the e-mail settings already used for other OS e-mails. Without them, staff see "E-mail is not set up yet" instead of a code.
- **File storage (bucket):** needed for videos only.

## Limits
- The code proves the person can open their own company e-mail. It cannot stop someone forwarding a file after they have downloaded it. The log and the reminder in the e-mail and on the page make it clear who downloaded each file and why.
- Files are not watermarked with the employee's name. This can be added later for PDFs.
