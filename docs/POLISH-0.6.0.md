# Polish before 0.6.0

No new features until 0.6.0 ships: we make what is there solid, consistent and simple. This list comes from audits of everything that changed since 0.5.2, done on 28 December 2026 at `52aac3614b` and `b4bfc224e7`. What waits until right after the release is in [POLISH-AFTER-0.6.0.md](POLISH-AFTER-0.6.0.md), the design for sign-in in [its proposal](proposals/PROPOSAL_SIGN_IN.md).

**One round is one subject**: a branch of its own, all reviews of the [orchestrate skill](../.claude/skills/orchestrate/SKILL.md), and the owner's yes before it lands, so `develop` can ship at any moment. The rounds are in order: first what loses someone's work, then what people see, then the clean-ups. A finished row goes in the commit that finishes it, a finished round goes whole, and the file goes with the release.

**How sure a row is** stands in it. *Run* means it was reproduced against the real code, *read* means nobody ran it, so reproduce it first. A fix named here is a hint, not a spec. Line counts are estimates. Effort is XS / S / M / L.

## Last, right before the tag

- [ ] **Update a copy of a real 0.5.2 server**: spreadsheets, chats on S3 and SSO passwords change for good, so look at real data after the update, and at a restore of the backup the update makes.
- [ ] **Run the MinIO tests by hand** (`scripts/s3-local/README.md`): CI never runs them.
- [ ] **Search once more for things that look different between apps**, with pictures side by side: a rule for new work doesn't find old differences.
- [ ] **Take the pictures of Calendar, Mail, Drive, Docs, Sheets, Slides and Vector again**, in the help center and on the site: Calendar's show the small month at the foot of the sidebar and the old height of the lists that open, Mail's have Report spam before Delete, and the others have Share before the bell or the bell before the comments.
- [ ] **By hand on real devices**: hold and drag a slide on an iPad, follow someone on a Stickies board on an iPhone, and open an exported Excel, Word and PowerPoint file in Office.
