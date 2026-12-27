# Changelog

What changes from one version to the next, newest first, in the style of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The app has no numbered releases yet; each heading is a point on `main`.

**If your ward deployed with the Deploy to Cloudflare button**, your copy of the code is a fork that does not update itself. Someone comfortable with GitHub merges this repository's `main` into it; Cloudflare then redeploys, and the database migrates itself on the next visit. Read the entries since your last merge first: anything a ward must do by hand is written there.

**Schema changes** are flagged here with the new `SCHEMA_VERSION` (`src/db.ts`). Migrations only ever add, and any older database is brought up to date, so skipping releases is safe; but code older than the schema it runs against is not, so roll back with a database backup to hand.

## Unreleased

First public release. Everything described in [README.md](./README.md), [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) and [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) is in it; `SCHEMA_VERSION` is 14.

### Added

- **Images and PDFs can be dragged into order.** In the editor's *Images and PDFs* card, drag a thumbnail to move it (on a phone, press and hold first). The order is the one members see, and for an announcement or a page that goes out with them, the one the copied email text and the announcements PDF use; it works on a new announcement, page or program before the first save too. Until something is dragged the order is the order of upload, as before, and a new upload goes last. `SCHEMA_VERSION` 14 adds `attachments.sort_order`; nothing to do by hand.
- **A one-page poster for a bulletin board.** The Printable Flyer menu now has a third choice, *Poster*: a single Letter page with the QR code 90 mm across and three steps that work on any phone (scan the code, follow the Weekly Notifications box, turn on notifications). A footer shows the ward's own home-screen icon, so members who already have the app know what to look for. It leaves out each platform's own steps because the page the code opens already shows them for the phone in hand. Anyone who can see the board can get in, so it belongs inside the building.

### Fixed

- **The printable flyer downloads again.** Since pdfmake 0.3.15, both Printable Flyer buttons said "Could not make the flyer" in every browser: that release renamed the file system the flyer registers its fonts in. The flyer now uses the new name, and its tests run against the real pdfmake, so a future rename fails there rather than on the dashboard.
- **A used invite link now says so.** The passkey invite page looked the same for a week after the link had been redeemed, and pressing Create Passkey again — the next Sunday, from the same bookmark — produced only a terse refusal, or on the phone that had redeemed it the browser's own. The page now checks the link as it loads: one already used says when, one expired or replaced says that, and each offers the sign-in page, where the passkey the link made gets them in.

### Changed

- **The app link in the announcements PDF is a panel.** The invitation that *Include a link to the app* adds was a line of text with a QR code hanging off the right margin. It is now a tinted panel: the QR on the left, and beside it the invitation as a heading (still the link), a line saying to scan the code or tap, and the day the link lapses. The copied text is unchanged.

### Added

- **Resource pages in the announcements export.** A resource page has a new box, *Can go out with the announcements*, off by default. A page with it ticked (and published) follows the announcements in the Preview, under a "Resources" heading: after a rule in the copied text, and starting a new page in the PDF, after the link to the app when that is included. The Preview shows a checkbox for each such page, ticked to begin with, so one can be left out of a particular week's copy. **Schema:** `SCHEMA_VERSION` 13 adds `pages.exportable`; an older deployment migrates itself on the next visit, with nothing to do by hand.
- **The announcements PDF says what it is.** Under the app's name the PDF now reads "Announcements" beside the date, and the file is named to match (`maple-grove-ward-announcements-2026-12-06.pdf`), for a ward whose app is named for the ward alone. A name that already contains the word is left as it was.

- **PDF attachments.** An announcement, a page or a program can carry a PDF (up to 5 MB) beside its images. The dashboard draws its first page as the thumbnail members see; tapping it opens the PDF in the app's own viewer, with a Done button (the phone's viewer would replace an iPhone home-screen app with the PDF, with no way back) and, for an announcement's or a page's, a share button to save or print it. A program's PDF link carries a token good until the program's window closes, and the dashboard's links to private PDFs one good for twelve hours, so a link opened outside the page that has the cookie still works. In the announcements preview and copy a PDF shows as its thumbnail, linked to it; Save as PDF prints a one-page PDF beside its announcement like an image, and a longer one the same way or, with "Print multi-page PDFs in full at the end" ticked, every page after the rest. **Schema:** `SCHEMA_VERSION` 12 adds `attachments.thumb_key` and `attachments.page_count`; a deployment on 10 migrates itself on the next visit, with nothing to do by hand.
