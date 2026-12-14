# Portal, teams and access

The [developer portal](https://developers.tapaworker.in) is where you make tokens, follow reviews, choose who can use a resource and work with your team. Publishing itself happens in the [CLI](publishing.md).

## Sign in

Sign in to the [developer portal](https://developers.tapaworker.in/login) with a link sent to your email address, or with a GitHub account that uses it.

### Get an account

The sign-in page says which of these applies today:

- **By invitation:** TapAworker, or the owner of a team, invites your email address. Sign in with that address.
- **Open sign-up:** signing in for the first time makes your account. If somebody invited you to their team, use the address they invited and you join the team instead.

### New accounts

An account you made yourself has lower limits until its first version is approved. Your overview in the portal shows them:

| | New account | After the first approval |
|---|---|---|
| Uploads a day | 5 | 20 |
| Test chats a day | 5 | 20 |
| Voice samples a day | 5 | 30 |
| People invited to the team | 3 in all | 20 at a time |
| Requests claimed at once | 1 | No limit |

Accounts TapAworker invited have the usual limits from the start. Add your name under **Profile** before you publish, because customers see who made a resource.

### Pages

| Page | What you do there |
|---|---|
| Overview | See what is in review, what needs you and how your code did this week |
| Start building | Get the files and commands for a tool, skill, rule, role, voice or Worker |
| Submissions | Follow a version through checks and review, see its quality tests with the conversations, and read the reviewer's notes |
| Test area | [Try a version](testing.md#try-it-in-the-portal) before customers get it |
| My resources | Choose who can use each resource, see what customers are asked to approve, its usage, and deprecate or withdraw a version |
| Logs | See each call of your code: whether it worked, how long it took and [why it failed](troubleshooting.md#when-it-fails-for-a-customer) |
| Requests | Find and claim [capabilities TapAworker needs](missing-resources.md) |
| Team | Invite people, switch between teams, and see who did what |
| CLI tokens | Make and revoke tokens |
| Profile | Your name, email settings, and signing out everywhere |

## CLI tokens

Make a token under **CLI tokens**. It is shown once. Then:

```bash
tapaworker login --token
tapaworker whoami
```

- Up to 10 tokens can be active. Each lasts up to 365 days (90 by default), and you get an email when one is about to expire.
- Give a token only the scopes it needs:

| Scope | Allows |
|---|---|
| `registry:read` | Reading your submissions and versions, and searching the registry |
| `registry:publish` | Publishing and deprecating versions |
| `registry:yank` | Yanking versions, which cannot be undone |
| `requests:claim` | Claiming and releasing requests |

- In CI, store the token as a secret and pass it as `TAPAWORKER_TOKEN`. Never commit it.

## Teams

Several people can work in one developer account.

| | Owner | Member |
|---|---|---|
| Publish, follow reviews, answer requests | Yes | Yes |
| Choose who can use a resource, make share codes | Yes | Yes |
| Make and revoke their own tokens | Yes | Yes |
| See and revoke everyone's tokens | Yes | No |
| Invite and remove people, set the team name | Yes | No |

- **Invite**: the owner enters an email address under **Team**. A team has up to 20 people besides the owner. The person joins by signing in with that address. Someone who already has their own developer account sees the invitation under Team and chooses to join.
- **Team name**: customers see it instead of the owner's name.
- **Several teams**: the portal shows one at a time. Switch under Team. A token belongs to the team it was made in, so make one per team.
- **Leaving or being removed** signs that person out of the team and revokes their tokens for it at once. What they published stays with the team.

Each person should use their own token, so that it can be revoked without stopping the others.

## Who can use a resource

Each resource has one of three settings, under **My resources** on its page:

| Setting | Who can use it |
|---|---|
| **Private** | Nobody yet. New resources start here, except one that answers a request: that starts public. |
| **Shared** | Only workspaces that entered one of your codes |
| **Public** | Every workspace. Only public resources can be dependencies of other developers' resources. |

Publishing and access are separate. A version must be `published` **and** the resource open to a workspace before that workspace can use it. So after your first version is published, choose Shared or Public.

### Share with one customer

1. On the resource's page choose **Shared** and make a code, for example `TAP-7K2M-9QXD-4HVB`.
2. Send the code to the customer. It is shown once, works for one workspace, and lasts 30 days.
3. In Console the customer opens **Hire**, chooses **I have a code**, sees what it is and who made it, and accepts.

You then see the name of their company, and nothing else about them. A resource can have 20 open codes. You can cancel a code that was not used, and remove a workspace later.

What happens next depends on the type:

| Type | For the customer |
|---|---|
| Worker | It appears in their catalogue, ready to hire |
| Code resource | The workspace Owner approves its permissions and domains first |
| Skill, policy, role, voice | It is there for the Workers they hire next |

### What a change does not do

Making a resource private, or removing a workspace, stops **new** use. Workers that already have it keep it. To stop a version everywhere at once, [yank it](publishing.md#5-deprecate-or-yank).

A resource that another developer's published resource depends on has to stay public.
