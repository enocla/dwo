# LEARN network map and cookie-auth feasibility

Probed 2026-12-15 against learn.uwaterloo.ca (Brightspace 20.26.11, LE API 1.100, LP API 1.64)
by signing the local `.dwo/profile` in with `lib/browser.js#signIn`, recording browser traffic,
then replaying requests from plain Node `fetch` with only the session cookies.

## Verdict

Feasible. Brightspace's official REST API ("Valence", `/d2l/api/...`) accepts the browser
session cookie directly. No OAuth app registration, API keys or browser rendering is needed.

| Property | Finding |
| --- | --- |
| Required cookies | `d2lSessionVal` and `d2lSecureSessionVal` (both HttpOnly, Secure, no Expires). The `d2lSameSiteCanary*` cookies are not needed. |
| Client binding | None observed. A Node `fetch` with no browser headers works, and so does `curl` from a Vercel Sandbox on an AWS IP (35.168.x.x) while the session was created on 129.97.x.x. |
| Idle timeout | 180 minutes (`D2L.PT.Auth.SessionTimeout.Init(userId, 180, 5, …)` on every page). The absolute maximum lifetime is unknown. |
| Keepalive | `POST /d2l/lp/auth/session/extend` returns 200 from Node, with or without `X-Csrf-Token`. |
| Rotation | No `Set-Cookie` on API or page responses. The cookie pair stays fixed for the session. |
| Invalid session | `403` with body `Authentication required`. HTML routes redirect to `/d2l/login` → ADFS. |
| Reads (GET) | Cookie only. |
| Writes (POST/PUT) | Cookie + `X-Csrf-Token`. The token is in every HTML page: `localStorage.setItem('XSRF.Token','<32 chars>')` in `/d2l/home`. |
| Side effects | Valence file downloads do not hit the UI's `.../viewContent/{topic}/{guid}/FinalizeView` ping, so they probably do not mark topics viewed. |

## Endpoints (all verified 200 with cookies only)

`LE=/d2l/api/le/1.100`, `LP=/d2l/api/lp/1.64`, `{ou}` = course org unit id.

### Identity and courses
- `GET /d2l/api/versions/`: supported API versions
- `GET {LP}/users/whoami`
- `GET {LP}/enrollments/myenrollments/?orgUnitTypeId=3&sortBy=-StartDate`: courses (paged via `PagingInfo.Bookmark`)
- `GET {LP}/courses/{ou}`: course details, `Path` = content root
- `GET {LP}/courses/{ou}/image?width&height`: course banner JPEG. Without a size it is a small thumbnail
- `GET {LE}/{ou}/classlist/`

### Announcements
- `GET {LE}/{ou}/news/`: items with `Title`, `Body.Html/Text`, `Attachments`, dates
- `GET {LE}/{ou}/news/{newsId}/attachments/{fileId}`: binary download
- `GET {LP}/feed/`: cross-course feed of recent announcements

### Grades
- `GET {LE}/{ou}/grades/values/myGradeValues/`: per-item and category points, weighted values, comments
- `GET {LE}/{ou}/grades/`: grade item definitions (max points, weight, category)
- `GET {LE}/{ou}/grades/final/values/myGradeValue`: final grade (404 until released)

### Content, PDFs and downloads
- `GET {LE}/{ou}/content/toc`: full module/topic tree. File topics have `TypeIdentifier:"File"` and `Url:"/content/enforced/..."`
- `GET {LE}/{ou}/content/root/`, `.../content/modules/{id}/structure/`
- `GET {LE}/{ou}/content/topics/{topicId}/file`: binary with `Content-Disposition` filename (verified on PDFs)
- `GET /content/enforced/{ou}-{code}/{file}`: same bytes via the raw path
- `GET {LE}/content/myItems/?orgUnitIdsCSV=…`, `.../myItems/due/?orgUnitIdsCSV=…`: items and due dates
- `GET {LE}/{ou}/content/completions/mycount/?level=1`: progress counts

### Assignments, quizzes, calendar, discussions
- `GET {LE}/{ou}/dropbox/folders/`, `.../folders/{id}/submissions/mysubmissions/`
- `GET {LE}/{ou}/quizzes/`
- `GET {LE}/{ou}/calendar/events/myEvents/?startDateTime=…Z&endDateTime=…Z` (both params are required)
- `GET {LE}/{ou}/discussions/forums/`
- `GET {LE}/{ou}/updates/myUpdates`: unread counts

These return `403 Not Authorized` when the course has the tool disabled, as dropbox, quizzes,
discussions and checklists do in MATH 235. This is a per-course permission and does not mean auth failed.
`.../dropbox/folders/{id}/feedback/user/{me}` returned 403 as a student. Feedback should come from `mysubmissions` / grades instead.

### Notifications (navbar)
There is no Valence endpoint for these. The navbar uses an internal RPC that returns `while(1);` + JSON with HTML fragments:

- `GET /d2l/NavigationArea/{ou}/ActivityFeed/GetAlertsDaylight?Category=N&isXhr=true&requestId=1`
  - `Category=0` → `AB_DL_PH_Alerts`
  - `Category=1` → `AB_DL_PH_Grades`, the bell ("Update alerts"): announcement, grade and content alerts with links to `/d2l/le/news/{ou}/{id}/view`, `/d2l/p/le/grades/{ou}`, `/d2l/le/content/{ou}/viewContent/{id}/View`
  - `Category=2` → `AB_DL_PH_Messages`

Parse the `<li class="d2l-datalist-item ...">` fragments, or rebuild the same feed from news, grade
`LastModified` and content `LastModifiedDate` via Valence.

### Newer Brightspace services (JWT)
- `POST /d2l/lp/auth/oauth2/token` with `X-Csrf-Token`, body `scope=*:*:*` → `{access_token, expires_at}` (1 hour, RS256, `iss=https://api.brightspace.com/auth`, `tenantid=fc9e5774-bb27-4d8d-a538-11719a029d4a`)
- Use it as `Authorization: Bearer` on `https://{tenant}.{organizations|enrollments|users}.api.brightspace.com/...` (Siren hypermedia). Verified 200. These are not needed for anything Valence already covers.

### What the UI pages themselves load
Grades (`/d2l/lms/grades/my_grades/main.d2l`), dropbox, quizzes, calendar and announcements pages are
server-rendered HTML. Widgets POST to `/d2l/le/news/widget/{ou}/RefreshNews` and `/d2l/le/calendar/{ou}/widget/LoadInnerCalendarView`.
The home course list uses `GET /d2l/le/manageCourses/api/mycourses?...` and `.../mysemesters`. The PDF viewer fetches the raw `/content/enforced/...` file.
None of these are needed if the API uses Valence.

## Implementation

The `/api/v1` routes (see README) use the cookie-export design. The sandbox worker's
`/cookies` socket route hands over the two cookies once the browser is signed in.
`lib/learn/` stores them encrypted, calls Valence directly and re-runs sign-in when
`403 Authentication required` appears. Hobby crons run only daily, so there is no
keepalive. An idle session is replaced on the next request instead.

Not verified against live data, because no course had them: discussion topics and posts,
assignment submissions and feedback files. Those normalizers follow the Valence schema
and read fields defensively.

Crowdmark has separate auth (its own session, reached through "Sign in with LEARN") and is not covered.
