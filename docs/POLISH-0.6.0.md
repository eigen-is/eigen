# Polish before 0.6.0

No new features until 0.6.0 ships: we make what is there solid, consistent and simple. This list comes from audits of everything that changed since 0.5.2, done on 28 December 2026 at `52aac3614b` and `b4bfc224e7`. What waits until right after the release is in [POLISH-AFTER-0.6.0.md](POLISH-AFTER-0.6.0.md), the design for sign-in in [its proposal](proposals/PROPOSAL_SIGN_IN.md).

**One round is one subject**: a branch of its own, all reviews of the [orchestrate skill](../.claude/skills/orchestrate/SKILL.md), and the owner's yes before it lands, so `develop` can ship at any moment. The rounds are in order: first what loses someone's work, then what people see, then the clean-ups. A finished row goes in the commit that finishes it, a finished round goes whole, and the file goes with the release.

**How sure a row is** stands in it. *Run* means it was reproduced against the real code, *read* means nobody ran it, so reproduce it first. A fix named here is a hint, not a spec. Line counts are estimates. Effort is XS / S / M / L.

## Round 2: Calendar, moving a series keeps every date

- [ ] **A monthly series loses dates when all of it moves** (M, run): Every third month on the 28th, moved from 28 April to 1 May for all events, has 1 April and 1 July and no 1 May. Monthly on the 1st until 15 September, moved one day back, loses one date. The code counts in days while months differ in length, and three searches repair the result, the reason for six fixes so far. Count in months for monthly and yearly rules: one function gives the rule, the start and the new place of each changed date. Two designers came to it apart from each other, and a prototype made 0 mistakes in 70,975 random moves where today's code made 1,828. About -35 lines. Still to prove: time zones, all-day events and the route. 3,500 lines of tests pin today's behavior. The "last Monday" row in [KNOWN-ISSUES.md](KNOWN-ISSUES.md) is in the same function, `shiftRRuleDays`, so the plan says whether this closes it.
- [ ] **No test splits an all-day series at a date** (XS): `calendar/series-edit.test.ts` stays green when the split loses the last date and gives it a time. One all-day split with a count, 12 lines.

## Last, right before the tag

- [ ] **Update a copy of a real 0.5.2 server**: spreadsheets, chats on S3 and SSO passwords change for good, so look at real data after the update, and at a restore of the backup the update makes.
- [ ] **Run the MinIO tests by hand** (`scripts/s3-local/README.md`): CI never runs them.
- [ ] **Search once more for things that look different between apps**, with pictures side by side: a rule for new work doesn't find old differences.
- [ ] **Take the pictures of Calendar again**, in the help center and on the site: they show the small month at the foot of the sidebar and the old height of the lists that open.
- [ ] **By hand on real devices**: hold and drag a slide on an iPad, follow someone on a Stickies board on an iPhone, and open an exported Excel, Word and PowerPoint file in Office.
