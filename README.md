# Training

Training platform for uinmgm workplace, served at https://uinmgmapp.github.io/training/. Run by the HR Training Team (HR Development Department).

Part 1 (this build): courses, rules for who must take each course (everyone, a unit and its sub-units, a position, or new joiners; due within N days; optional repeat every N months), assigning people by hand, recording results (passed, attended, failed; score against the pass mark), excusing or cancelling, My training, My team for managers, records with filters and CSV. New joiners and people who move get their courses automatically; leavers' open training is cancelled. The field app's Self > Training tile shows each person's training.

Access: Admin > Employees > Access, platform `training`, role `admin` (runs courses and rules) or `trainer` (assigns and records). Everyone sees their own training; managers see their direct reports'. Changes need the authenticator.

Next parts: sessions and QR attendance, licences and certificates with expiry (shown on the employee profile), self-learning and quizzes, reports and security awareness results to eGRC (CTL-014).

Data lives in the core Supabase project (schema `trn`, migration `20261225200000_training.sql` in uinmgmapp.github.io). Shared code in `src/shared` is copied from the portal repo's `packages/shared`.
