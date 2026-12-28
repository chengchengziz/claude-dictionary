# ClaudeDictionary

An English vocabulary app for Chinese speakers, on Windows, in the browser, and on a phone. Select a word anywhere, see what it means in that sentence, save it, and review it later with spaced repetition.

[中文说明](README.zh-CN.md)

I built this for my own daily use with AI-assisted development (Claude Code). I defined what each part should do, tested it in everyday reading, and decided what to change.

## What it does

- **Look up words anywhere.** Select text in any Windows app and press Ctrl+C twice, or use the browser extension on a web page.
- **Explain words in context.** The app keeps the original sentence and asks the OpenAI API for the meaning in that sentence, plus examples and a subject category.
- **Learn chunks, not just words.** It picks out phrases such as *play a role in* from sentences the user has read, then brings them back in new contexts.
- **Schedule reviews.** Words and chunks each follow their own FSRS schedule.
- **Work offline.** An offline dictionary covers basic definitions without an API key.
- **Sync with a phone.** The mobile version runs as a claude.ai artifact and syncs both ways through the browser extension.

## How it is built

| Part | Technology | Code |
|---|---|---|
| Core: data, dictionary, scheduling, AI calls, local API | Node.js | `src/main` |
| Desktop shell: windows, tray, global text capture | PowerShell, WinForms, WebView2 | `src/desktop` |
| Interface | Preact and htm, no bundler | `src/renderer` |
| Browser extension | Chrome/Edge Manifest V3 | `extension` |
| Mobile version | Single-page claude.ai artifact | `mobile` |

### Design decisions

- **Structured AI output.** Requests use a JSON Schema, and a background queue retries failed jobs.
- **Leaving Electron.** Version 1 used Electron. Windows Smart App Control blocked the unsigned build, so version 2 runs only on signed runtimes: Node.js and Microsoft's own components.
- **Limited local access.** The local API listens on `127.0.0.1` and accepts requests only from the extension's fixed ID. The interface uses a random token created at each start.
- **Limited data sharing.** Vocabulary data is stored locally. OpenAI receives only the text needed for each request, not the whole library. The API key is encrypted with Windows DPAPI.

## Run it

Requires Windows 11 and Node.js.

1. Run `npm install`.
2. Download the [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4258.31) NuGet package. Copy `Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll`, and the x64 `WebView2Loader.dll` into `vendor/webview2/`. They are Microsoft files, so they are not included here.
3. Run `npm start`.
4. Optional: add an OpenAI API key in Settings, and load the `extension` folder as an unpacked extension.

Mobile sync needs your own copy of `mobile/index.html` published as an artifact, with its address set in `src/main/constants.js`.

## Tests

```
npm test
npm run test:e2e
```

`npm test` runs 40 unit tests. The end-to-end tests use Playwright and open real app and Edge windows.

## Credits

- Dictionary data: [ECDICT](https://github.com/skywind3000/ECDICT) (MIT)
- Review scheduling: [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) (MIT)

The interface and code comments are in Chinese.

## Copyright

Copyright (c) 2026 Rui Chen. All rights reserved. This code is shared so that people can review my work. Please contact me before reusing it. Third-party components keep their own licences.
