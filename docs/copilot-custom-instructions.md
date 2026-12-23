# Custom instructions for Copilot

Create `copilot/copilot-instructions.md` in Theia's configuration directory on the machine that runs the backend.
The default path is `~/.theia/copilot/copilot-instructions.md`.
If you set `THEIA_CONFIG_DIR`, use `$THEIA_CONFIG_DIR/copilot/copilot-instructions.md` instead.

Write your instructions in Markdown and save the file. The next Copilot request uses the new instructions.
To turn them off, delete the file or leave it blank.

The instructions apply to every request that uses a Copilot model, including code completion and commit messages.
Avoid rules that add text to every response. For example, a fixed sign-off can make a JSON response invalid.

Theia does not load instruction files from the workspace or from your own Copilot CLI configuration.
