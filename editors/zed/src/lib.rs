use zed_extension_api as zed;

struct TideExtension;

impl zed::Extension for TideExtension {
    fn new() -> Self {
        Self
    }

    fn language_server_command(
        &mut self,
        _language_server_id: &zed::LanguageServerId,
        worktree: &zed::Worktree,
    ) -> zed::Result<zed::Command> {
        let bin = worktree
            .which("tide-lsp")
            .unwrap_or_else(|| "/Users/timiadesina/.local/bin/tide-lsp".to_string());

        Ok(zed::Command {
            command: bin,
            args: vec![],
            env: Default::default(),
        })
    }
}

zed::register_extension!(TideExtension);
