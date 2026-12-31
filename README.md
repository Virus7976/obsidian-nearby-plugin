# Nearby

> [!important] Nearby is now part of Clips
> Nearby gets no more updates. Everything it did is in the [Clips](https://github.com/Virus7976/Obsi-Clips) plugin now.
>
> 1. Install **Clips** from Community plugins.
> 2. Open the Clips side bar and click the radar button, **Follow the paragraph**.
> 3. Turn Nearby off. Your Nearby settings come over to Clips by themselves.
>
> Clips shows the clips that fit the paragraph at your cursor, then your notes and words that fit it, the same as Nearby did.

Nearby shows the notes, quotes and words from your vault that fit the paragraph you are writing. It is a side pane that updates when you stop typing.

Write about fear, and it shows the film you clipped a scene from, the book quote you highlighted, and the word you saved last week that means "weighed down". Click to put a link, a quote or the word in your note.

## How to use it

1. Open the pane: click the radar icon in the ribbon, or run **Nearby: Open**.
2. Write in a note. When you stop typing, the pane reads the paragraph your cursor is in.
3. The pane looks like Obsidian's own Search pane. It lists the films, books and videos that fit, then your own notes, then your words.
   - Click a name to open it. You see the pieces of that note that fit, with the shared words highlighted.
   - Point at a piece and click **Insert** to put it in as a quote, with its link under it. Click the piece itself to open the note there.
   - Right-click a name for **Insert link**, **Insert quote**, **Pin to the top** and **Open in new tab**.
   - Drag a name into your note for a link. Drag a piece for a quote.
   - Hold Ctrl (Cmd on a Mac) and point at a name to see Obsidian's page preview.
   - Click a word to put it in at your cursor.
   - Two notes about one film or book (say, a movie tracker's note and a clipping) show as one row.
4. Click a word to put it in your note. A check shows the words already in this paragraph.

The search box at the top finds notes and words for what you type. Press Esc to go back to your paragraph.

The filter button at the top of the pane shows only films, books, videos or other kinds of note.

The pane holds still while your mouse or keys are in it, so a card never moves away as you reach for it.

## How it finds what fits

- **Shared words.** Rare words count more than common ones. One word in common is not enough: a piece must share two words, or say the shared word more than once.
- **Names.** A note you name or link in your paragraph comes first, marked "You named it".
- **Meaning (optional).** A small model finds pieces that say the same thing in other words, like "afraid" and "dread". It runs on your device. See below.

Each result says why it shows: the words it shares with your paragraph, "You named it", or "close in meaning".

## What a note is

Nearby reads the kind of each note from things most vaults already have:

- A property such as `type`, `kind`, `category` or `categories` (for example `type: film`, `categories: [[Books]]`).
- Tags such as `#book` or `#media/podcast`.
- A `source` or `url` from YouTube, IMDb or Goodreads.
- A folder such as `Books`, `Movies` or `Clippings`.

The picture comes from a `cover`, `poster`, `image`, `thumbnail` or `banner` property, or else the first picture in the note.

This works with notes from Web Clipper, Book Search, movie trackers and notes you type yourself.

## Words

Nearby shows your saved words that fit the paragraph:

- Notes with the tag `#word` or `#vocab` (you can change this in Settings), or a `word` property. The note name is the word, and its first lines are the meaning.
- The word lists of the Obsi apps (ObsiTube, ObsiRead, ObsiLearn), when they are in your vault.

## Settings

- **Cards**: how many notes show.
- **Wait after typing**: how long to wait before the cards change.
- **Folders to leave out**: for example a folder of templates. The folder of Obsidian's Templates plugin is always left out.
- **Words**: turn the list on or off, and pick which tags make a note a word.
- **Match by meaning**: get or remove the meaning model, and pick how close a note must be.

## Privacy and network use

Nearby reads your notes on your device. It sends nothing anywhere.

It uses the network once, and only when you press **Get it** in Settings: it downloads the meaning model (15 MB) from huggingface.co. It keeps a 4 MB copy in the plugin folder. If the Clips plugin already has this model, Nearby uses that copy and downloads nothing.

## Install

Until Nearby is in the community plugin list, install it with [BRAT](https://github.com/TfTHacker/obsidian42-brat): add `Virus7976/obsidian-nearby-plugin`.

## For plugin authors

The pane's rows carry `data-sidebar-jump-row` and the other Sidebar Jump marks, so Sidebar Jump's Vim keys move through cards and words.

## Credits

The meaning model is [potion-base-4M](https://huggingface.co/minishlab/potion-base-4M) by Minish Lab (MIT).
