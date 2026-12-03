# Try PixelWhy in two minutes

This folder is a tiny static site. PixelWhy needs no build step for it.

1. Copy this folder somewhere new, then create a Git history for it:

   ```bash
   git init
   git add .
   git commit -m "Initial site"
   ```

2. Open the folder in VS Code and make a "restyle" change in `styles.css`:
   - in `.btn-primary`, change `background: var(--brand);` to `background: #7c3aed;`
   - in `.card`, change `padding: 24px;` to `padding: 56px 24px;`

3. Run **PixelWhy: Scan Visual Changes**. Open the pricing page in the report,
   select the highlighted area and choose **Find the line responsible**.
