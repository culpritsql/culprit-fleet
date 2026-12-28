use culprit_model::{Engine, sql::statement_body_for_grammar};

const MAX_TITLE_CHARS: usize = 180;

/// Parameter declarations can occupy the entire preview. Only the list label
/// starts at the statement body. The inspector keeps the collector's exact SQL.
pub(super) fn statement_label(text: &str, engine: &Engine) -> Option<String> {
    let body = statement_body_for_grammar(text, engine.grammar());
    (!body.is_empty() && body != text.trim_start())
        .then(|| body.chars().take(MAX_TITLE_CHARS).collect())
}
