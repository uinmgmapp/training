# Training

Training platform for uinmgm workplace, served at https://uinmgmapp.github.io/training/. Run by the HR Training Team (HR Development Department).

Part 1 (this build): courses, rules for who must take each course (everyone, a unit and its sub-units, a position, or new joiners; due within N days; optional repeat every N months), assigning people by hand, recording results (passed, attended, failed; score against the pass mark), excusing or cancelling, My training, My team for managers, records with filters and CSV. New joiners and people who move get their courses automatically; leavers' open training is cancelled. The field app's Self > Training tile shows each person's training.

Access: Admin > Employees > Access, platform `training`, role `admin` (runs courses and rules) or `trainer` (assigns and records). Everyone sees their own training; managers see their direct reports'. Changes need the authenticator.

Part 2 (live): licences and certificates. Each has issue and expiry dates and the scanned copy (private bucket trn-licences, folder per person); no licence or ID numbers are kept. People add their own and the Training Team checks them (nobody checks their own); renewing replaces the old one. Expiring ones show in My work for the person, their manager and the Training Team (reminder days set in Licences). Shown on the Employee portal, the HR record and the field app.

Part 3 (live): sessions. Plan a session of a course (time, place, site, trainer, places), invite everyone who still needs it or pick people, show a check-in QR that changes every minute (signed per session; the secret is never readable), and people check in with the field app (Self > Training > Check in, or any scan; works offline within the code's minute). The trainer can mark people present or add walk-ins, then closes the session with each result, which updates their training.

Part 4 (live): self-learning and quizzes. A course can have a reading (PDF in private bucket trn-materials, readable by everyone signed in), a video link and a quiz (questions with 2 to 8 answers, one or more right; random set per try, tries limit, pass mark default 80%). The server marks quizzes and never sends the right answers to the browser; a pass finishes the course (and sets up the next round of a repeating rule). Courses can be open to anyone (self-paced). Certificates print from My training. Links from the field app and the Employee portal open the course (#learn-<course id>).

Part 5 (live): Self-learning Center (Learning center tab, #center). Course library (open courses and courses assigned to the person, with search, category and each person's status), learning paths (ordered sets of courses with a progress bar; a rule can give a whole path, and adding a course to a path gives it to everyone the path's rules cover), and resources (PDF guides in trn-materials or https links to videos and recordings, English, Thai or both). A resource can ask everyone, a unit or a position to confirm they have read it within N days; the confirm button works only after they opened it, and "ask again" starts a new version. The Training Team sees who has and hasn't confirmed (CSV) and opened counts, and features items at the top. Learning hours per person per year show in the center, My training and My team. Linked from the Employee portal and the field app's Self > Training.

Next part: reports and security awareness results to eGRC (CTL-014).

Data lives in the core Supabase project (schema `trn`, migration `20261225200000_training.sql` in uinmgmapp.github.io). Shared code in `src/shared` is copied from the portal repo's `packages/shared`.
