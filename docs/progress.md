# Progress

**2026-12-25: Laiby interface, first phase.** Built the design system, showcase, workspace port, Subscribers, Campaigns and Import in `app/`, with design rules and QA.
Everything runs on mock data in the browser; no mail is sent and no AI model is called.
Next: founder review of the four screens, then the server side behind `app/src/data/types.ts`.

**2026-12-25: Joining by mail, with a server.** One verified mail joins at once; every group has its own address and editable reply; every mail carries a way out. New Groups screen, sign-in and live updates; `server/` on PostgreSQL.
Not done: campaign sending and scheduling on the server, live test with Mailgun and Brevo, hosting.
Next: domain, provider accounts and hosting, then campaign sending.

**2026-12-25: Campaign sending, on the server.** Planning, sending, live progress, delivery results, test mail to the owner and pictures in mail. The calendar is checked at every batch; nobody gets a mail twice.
Not done: live test with Mailgun and Brevo, hosting, real AI answers. Drafts still live in the browser that wrote them.
Next: domain, provider accounts and hosting; then a first real send to a small list.
