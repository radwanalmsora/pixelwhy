# Using PixelWhy with AI agents

AI agents are fast and they often change more than you asked for. PixelWhy lets an agent verify its own UI changes: it renders
the app before and after, and reports what changed with the exact file and line.

## VS Code chat

PixelWhy registers a tool for VS Code's agent mode. You can:

- mention it in a prompt: `Restyle the pricing buttons, then check the result with #pixelwhy`, or
- let the agent decide to call it after it edits UI code.

VS Code asks for confirmation before the tool runs, because it starts your app. The tool accepts:

| Input | Meaning |
| --- | --- |
| `routes` | Page paths to check, such as `["/pricing"]`. Defaults to your configured routes plus linked pages. |
| `explain` | Trace changed areas to lines of code. Default `true`. |
| `maxExplanations` | How many areas to trace, 0 to 10. Default `3`. |

## Claude Code

Run **PixelWhy: Connect an AI Agent (MCP)** in VS Code, choose **Claude Code**, and run the command it copies in a terminal:

```bash
claude mcp add pixelwhy -- node "<path>/pixelwhy-mcp.js"
```

The path points to a small launcher that PixelWhy writes into its global storage folder, so it keeps working after updates.
By default the server is added for you, in this project. See the
[Claude Code MCP documentation](https://code.claude.com/docs/en/mcp) for other scopes and options.

## Cursor and other MCP clients

Choose **Cursor and other MCP clients** in the same command, and paste the JSON into your client's MCP configuration, for example `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pixelwhy": {
      "command": "node",
      "args": ["<path>/pixelwhy-mcp.js"]
    }
  }
}
```

You can also run the server directly: `node dist/mcp.js` inside the extension folder. It speaks the MCP stdio transport.

## The MCP tool

**`check_visual_changes`** accepts:

| Argument | Meaning |
| --- | --- |
| `workspace` | Absolute path of the project. Defaults to `PIXELWHY_WORKSPACE`, then the server's working directory. |
| `routes` | Page paths to check. |
| `explain` | Trace changed areas to lines of code. Default `true`. |
| `maxExplanations` | Areas to trace, 0 to 10. Default `3`. |
| `includeImages` | Attach before and after close-ups. Default `true`. |

The project's `.vscode/settings.json` is honoured (`pixelwhy.routes`, `pixelwhy.viewports`, `pixelwhy.startCommand` and the
others), so the agent and the editor use the same configuration. Progress is reported while it runs, and a cancelled request
stops the scan and cleans up.

## What the agent receives

```text
PixelWhy compared the working copy with HEAD (fc727bd).
2 of 4 views look different (6 changed areas).

/pricing.html at Desktop (1280px)
  Before: /project/.pixelwhy/reports/20261201093000-a1b2c3/v3-before.png
  After:  /project/.pixelwhy/reports/20261201093000-a1b2c3/v3-after.png
  Area 1: 1280x278px at x=0, y=236
    Confirmed cause:
      styles.css:98
      -   padding: 24px;
      +   padding: 56px 24px;
```

With the MCP server, small before and after close-ups of the largest areas come as images next to the text.

## Tips

- Ask the agent to run the check **after** it finishes editing, and to fix only what was not intended.
- Areas you mark as intended stay hidden in later scans, so the agent is not asked to undo deliberate changes.
- Anything the agent receives is shared with its provider. See [PRIVACY.md](../PRIVACY.md).
