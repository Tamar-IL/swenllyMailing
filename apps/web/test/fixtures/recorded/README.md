Responses recorded from the real API (`npm run dev` equivalent, throwaway database, seeded tenant, one
neutral test send, one broadcast set to `paused / owner_inactive` by SQL because no UI path reaches a
mid-send pause in a fixture run). They are the reference `test/ft2-contract.test.ts` holds the fixture
checker (`test/helpers/contract.ts`) against: if the server's shape changes, re-record and the checker
or the web types must change with it.
