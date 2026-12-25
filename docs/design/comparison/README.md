# Workspace: prototype vs implementation

The same script drives both pages through 122 states at 1440×900, 1024×768, 768×1024 and 390×844 and captures them at identical size. A pixel counts as different when a channel-averaged difference exceeds 16 of 255.

**Result:** 122 of 122 states reached, 41 pixel-identical, 118 below 1% different. The four above 1%:

| State | Different | Why |
|---|---|---|
| `390-code`, `768-code`, `1440-code` | 7.7%, 3.4%, 2.0% | Selected text uses the brand green instead of the browser's blue |
| `390-test` | 1.8% | The native select was replaced by the shared one, as the brief requires |

Smaller differences come from the same two causes, timestamps, whether a scroll indicator is showing, near-identical prototype colours merged into one token, and the composer keeping focus after sending.

**Intended addition, hidden during comparison:** the sidebar has two more links, דיוורים and מנויים, to reach the new screens.

The images show prototype, implementation, and an overlay with differences in red. All figures: `results.txt`.

To repeat, from `app/` with `npm run build` and `npm run preview` running, and the prototype served on another port:

```bash
python3 -m http.server 4174 -d ../design/reference
```

```bash
node scripts/compare/capture.cjs http://localhost:4174/laiby-workspace-v12.html /tmp/ref
```

```bash
node scripts/compare/capture.cjs "http://localhost:4173/#/?reference" /tmp/impl
```

```bash
python3 scripts/compare/diff.py /tmp/ref /tmp/impl /tmp/diff
```
