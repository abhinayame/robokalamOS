# Photos, videos and files in the team inbox

Migration: `062_inbox_media.sql`.

## Received
- **Photos, videos, voice notes and documents** are downloaded with the token of the WhatsApp number they arrived on (Engage → Numbers). Before this change, only the server's own `META_WA_TOKEN` was tried.
- **Failed downloads.** If a download fails, the message shows **↻ Try again**. Meta keeps the file for about 30 days, and Meta's media id is now kept so the download can be repeated.
- **Messages that are not text or a file** are shown as what they are:
  - a location, with a map link
  - a shared contact
  - a reaction
  - a WhatsApp system message
  - a message WhatsApp does not pass on to apps. This includes messages from other businesses, polls, view-once photos and edited or deleted messages. These read "⚠️ WhatsApp did not pass this message on to the app … Open WhatsApp on the phone to see it".
- The bots never answer these messages; they are for the team.
- **Older messages.** Messages saved before this change as `[media]` cannot be recovered: Meta's media id was not kept. The inbox now labels them instead of showing the bare placeholder.

## Sent
- **Bot media steps** keep the photo / video / document link with the message, so the chat shows the photo itself.
- **Templates** (inbox, new chat, campaigns, sequences, scheduled) are logged as their real text, with the values filled in. The header photo, video or document is shown too.
- **Files the team attaches** were already shown.

## Previews while writing
- **Template editor:** the uploaded sample photo or video appears in the phone preview.
- **Template cards:** each card shows the header sample that Meta keeps with the template.
- **Bot builder:** the media step shows the photo or video from its link, and the simulator shows it as the family will.
- **Header links:** the template header link (inbox, new chat, campaigns) shows a preview, or says when the link cannot be shown (not public, not a direct link).

## Server
- The content security policy now allows `https:` for `media-src`, so videos from links can play. It already allowed `https:` for `img-src`.
