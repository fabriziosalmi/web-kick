# Contributing to web-kick

Thanks for your interest. web-kick is a vanilla-JS, dependency-free
audiovisual instrument. Contributions of all sizes are welcome.

## Running locally

The app uses ES modules and an AudioWorklet, so it must be served over HTTP
from `localhost` or over HTTPS. Opening `index.html` from the filesystem
(`file://`) does not work.

```sh
git clone https://github.com/fabriziosalmi/web-kick.git
cd web-kick
python3 -m http.server 8000
# open http://localhost:8000
```

Any static server works (`npx serve`, `php -S localhost:8000`, a Live Server
extension, etc.).

## Project layout

See [README-modules.md](README-modules.md) for the full module breakdown.
Key files:

- `modules/kick-worklet.js`: everything that makes sound (audio thread)
- `modules/visuals.js`: the one-pass WebGL2 renderer
- `app.js`: the frame loop, driven by events stamped in the audio clock

## Making changes

1. Branch off `main`.
2. Keep it dependency-free and buildless — it must stay a static page.
3. There's no test suite for the app; CI runs `node --check` on the JS. Please make sure
   your sources parse and the page runs (serve it and press Start). The DSP
   can be rendered offline in Node, see README-modules.md.
4. Match the surrounding code style (no framework, small modules, no globals).
5. Open a PR against `main` with a clear description of the change.

## Releases (maintainers)

Set the version in the `version` meta tag of `index.html`, write the
`CHANGELOG.md` section, then run `node scripts/sync-citation.mjs` before the tag:
it moves `CITATION.cff` to that version and day. CI fails when it was not run.

## Reporting bugs / ideas

Use the issue templates. For visual changes, a screenshot or short screen
recording helps a lot.
