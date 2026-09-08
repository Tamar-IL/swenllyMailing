# Red-team pass 2 regression tests (failing by design until fix round 3)

Canonical copies of the nine `RT2-*` regression files from `docs/review/23-red-team-pass2.md`,
preserved here — outside every test glob — so they survive the session. Fix round 3 moves each
into `apps/api/test/acceptance/` unchanged as it makes it pass. 20 of 25 assertions fail at
commit time; each file also carries the one case the first fixes lacked: **a normal, verified
message sent after the attack must still work.**
