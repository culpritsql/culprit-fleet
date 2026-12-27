//! ADX sends the newest native intervals first. Once either transport
//! budget runs out, discard the entire unfinished time group. Its boundary
//! is exclusive on the next page, including for concurrent populations.
use super::{BTreeMap, Member, Read, Result, UtcInstant, decode, invalid};

pub(super) struct Page {
    pub reads: BTreeMap<String, Read>,
    pub earlier_until: Option<UtcInstant>,
    pub oversized: bool,
}

impl Page {
    pub fn admit(
        mut rows: Vec<(String, String)>,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<Self> {
        let overflow = rows
            .pop_if(|(kind, _)| kind == "earlier")
            .map(|(_, at)| UtcInstant::parse(&at))
            .transpose()?;
        let mut reads = BTreeMap::<String, Read>::new();
        for (kind, data) in rows {
            super::check_active(cancel)?;
            let member: Member = decode(&data)?;
            reads.entry(member.range).or_default().add(&kind, data)?;
        }
        let truncated = overflow.is_some();
        let earlier_until = match overflow {
            None => None,
            Some(cutoff) => {
                // All markers precede their detail rows at each clock. Other
                // intervals at that clock must move with the unfinished one.
                let mut oldest = None;
                for read in reads.values() {
                    let from = &read.interval.as_ref().ok_or_else(invalid)?.from;
                    if from < &cutoff {
                        return Err(invalid());
                    }
                    if from > &cutoff {
                        oldest = Some(oldest.map_or(from, |prior: &UtcInstant| prior.min(from)));
                    }
                }
                let boundary = oldest.cloned();
                reads.retain(|_, read| read.interval.as_ref().is_some_and(|i| i.from > cutoff));
                boundary
            }
        };
        Ok(Self {
            oversized: truncated && reads.is_empty(),
            reads,
            earlier_until,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::{Row, clock, header, interval, runtime, sample};
    use super::*;

    fn admit(rows: Vec<Row>) -> Result<Page> {
        Page::admit(rows, &tokio_util::sync::CancellationToken::new())
    }

    fn cutoff(hour: u8) -> Row {
        ("earlier".into(), clock(hour))
    }

    #[test]
    fn drops_all_populations_at_the_cutoff_and_cursors_from_the_oldest_retained_start() {
        let recent = interval(13);
        let retained = interval(11);
        let partial = interval(10);
        let mut concurrent = interval(10);
        concurrent.range = "f".repeat(64);
        concurrent.source = "e".repeat(64);
        concurrent.original.source_scope_id = concurrent.source.clone();
        let data = runtime(1, 2.);
        let page = admit(vec![
            header(&recent),
            sample(&recent, &data),
            header(&retained),
            sample(&retained, &data),
            header(&partial),
            header(&concurrent),
            sample(&partial, &data),
            cutoff(10),
        ])
        .unwrap();
        assert_eq!(page.earlier_until, Some(retained.from));
        assert_eq!(page.reads.len(), 2);
        assert!(page.reads.contains_key(&recent.range));
        assert!(page.reads.contains_key(&retained.range));
        assert!(!page.oversized);
    }

    #[test]
    fn an_unseen_earlier_bucket_and_an_oversized_newest_bucket_have_distinct_cursors() {
        let newest = interval(10);
        let fits = admit(vec![
            header(&newest),
            sample(&newest, &runtime(1, 1.)),
            cutoff(9),
        ])
        .unwrap();
        assert_eq!(fits.earlier_until, Some(newest.from.clone()));
        assert!(!fits.oversized);
        for rows in [vec![header(&newest), cutoff(10)], vec![cutoff(10)]] {
            let page = admit(rows).unwrap();
            assert!(page.oversized);
            assert!(page.reads.is_empty());
            assert!(page.earlier_until.is_none());
        }
        let empty = admit(vec![]).unwrap();
        assert!(!empty.oversized);
        assert!(empty.earlier_until.is_none());
    }

    #[test]
    fn a_bad_boundary_or_an_orphan_cannot_silently_drop_a_range() {
        let range = interval(10);
        for rows in [
            vec![("earlier".into(), "not a timestamp".into())],
            vec![cutoff(10), header(&range)],
            vec![header(&range), cutoff(11)],
            vec![header(&range), header(&range)],
            vec![sample(&range, &runtime(1, 1.)), cutoff(10)],
        ] {
            assert!(admit(rows).is_err());
        }
    }
}
