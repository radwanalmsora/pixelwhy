## Find the line responsible

Pink boxes mark what changed. Select one, then choose **Find the line responsible**.

PixelWhy re-renders your app with different subsets of your edits until the smallest cause is left, then checks it both
ways. You get the file, the line and a diff, with one of these labels:

- **Confirmed cause**: the lines alone reproduce the change, and without them it disappears.
- **Sufficient cause**: the lines alone reproduce the change, but other edits can cause it too.
- **Narrowed down**: the search hit its limit; the cause is in these lines.
- **Unstable area**: the area changes by itself. Hide it with `pixelwhy.maskSelectors`.

From there you can open the line, revert only those lines, mark the change as intended, or hand a ready-made prompt to your
AI agent.
