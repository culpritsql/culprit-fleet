//! Count final query rows, not runtime samples. A body used by one row stays
//! inline. Repeated bodies belong to this response only, scoped by source,
//! definition ID and the validated digest of the published bytes.
use super::{
    BTreeMap, CancellationToken, Entry, Group, Population, Result, Statement, check_active,
};
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct StatementText {
    source: String,
    id: String,
    text: String,
}

type Key = (String, String, String);

fn key(source: &str, sql: &Statement) -> Key {
    (source.to_owned(), sql.id.clone(), sql.digest.clone())
}

#[derive(Default)]
pub(super) struct SharedStatements {
    uses: BTreeMap<Key, Option<usize>>,
    pub texts: Vec<StatementText>,
}

impl SharedStatements {
    pub(super) fn for_populations(
        populations: &BTreeMap<Group, Population>,
        cancel: &CancellationToken,
    ) -> Result<Self> {
        let mut shared = Self::default();
        for (group, population) in populations {
            for sql in population
                .queries
                .values()
                .filter_map(|query| query.sql.as_deref())
            {
                check_active(cancel)?;
                match shared.uses.entry(key(&group.source, sql)) {
                    Entry::Vacant(slot) => {
                        slot.insert(None);
                    }
                    Entry::Occupied(mut slot) => {
                        slot.get_mut().get_or_insert_with(|| {
                            let index = shared.texts.len();
                            shared.texts.push(StatementText {
                                source: group.source.clone(),
                                id: sql.id.clone(),
                                text: sql.text.clone(),
                            });
                            index
                        });
                    }
                }
            }
        }
        Ok(shared)
    }

    pub(super) fn index(&self, source: &str, sql: &Statement) -> Option<usize> {
        self.uses.get(&key(source, sql)).copied().flatten()
    }
}
