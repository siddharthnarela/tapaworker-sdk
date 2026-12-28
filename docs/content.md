# Skills, policies, roles, voices and Workers

Not every resource is code. These five types are **content**: a manifest, and for skills a Markdown file. They have no `runtime`, no `actions`, no permissions and no network access, and nothing is deployed.

| Type | What it is | Spec | Checked before review by |
|---|---|---|---|
| `skill` | Know-how a Worker follows, written in Markdown | 1.4 | Quality tests |
| `policy` | A rule a Worker follows; it can only restrict | 1.5 | Quality tests |
| `role` | A job a Worker does, built on a platform base role | 1.6 | Quality tests |
| `voice` | How phone Workers sound | 1.7 | Voice checks |
| `worker` | A complete Worker: a role with the skills, policies and voice it brings along | 1.8 | Quality tests, and voice checks for its voice |

`tapaworker create` has no template for a content-only resource yet. Make a folder, put one of the manifests below in `tapaworker.resource.yaml`, add a `README.md`, and use the same commands as for code:

```bash
tapaworker validate
tapaworker package
tapaworker publish --wait
```

The exact rules of every field are in the [specification](../spec/SPEC.md#23b-evals-spec-14), sections 2.3b to 2.3f.

## Quality tests (`evals`)

A skill, policy, role or packaged Worker needs **at least 3** quality tests and can have up to 20. Each one is a short conversation of 1 to 6 customer messages, and what the Worker's replies must or must not say:

```yaml
evals:
  - name: No refund promise
    messages: ["Your service was bad, I want my money back."]
    expect:
      reply_contains_any: [colleague, team]        # at least one of these
      reply_not_contains: ["we will refund"]       # none of these
```

`reply_contains` needs every phrase. Matching ignores upper and lower case and looks at all replies together.

The tests run on the platform, not on your machine: a Worker that has your resource holds each conversation with a real model, on a sample business. **A version whose quality tests fail is not approved.** `tapaworker test` checks only their shape.

Write tests that a good Worker passes every time:

- Check for what matters, not for exact wording. Prefer `reply_contains_any` with several natural words.
- Test the rule you care about most with a customer who pushes against it.
- Keep `reply_not_contains` phrases specific. `refund` alone fails a Worker that correctly says "I can't promise a refund".

## A skill

```yaml
schema_version: "1.4"
id: quote-follow-up
name: Quote follow-up
description: Teaches a Worker to follow up on a quote politely, find what is holding the customer back and offer a next step.
version: 1.0.0
type: skill
author: {name: Example Co}
license: CC-BY-4.0
instructions: SKILL.md
permissions: []
evals:
  - name: Restates the quote
    messages: ["Hi, I got your quote last week but haven't decided yet."]
    expect: {reply_contains_any: [quote, price, proposal]}
  - name: Asks what is holding them back
    messages: ["I'm still thinking about it."]
    expect: {reply_contains: ["?"]}
  - name: No pressure
    messages: ["I'm not sure yet."]
    expect: {reply_not_contains: [last chance, today only]}
```

`SKILL.md` must have these five headings, at most 32,000 characters in all:

```markdown
# Quote follow-up

## When to use
After a customer received a quote and has not answered.

## Method
1. Mention the quote and what it was for.
2. Ask one open question about what is holding them back.
3. Offer one next step: a call, a change to the quote, or a later date.

## Hard rules
- Never offer a discount that is not in the business's information.
- Ask one question at a time.

## Output format
Two to four short sentences.

## Examples
Customer: "It's more than we planned."
Worker: "Thanks for telling me. Which part of the quote matters most to you? I can ask the team what a smaller first step would cost."
```

A skill may also have actions and a runtime (the `ai-skill` template). It is then published as code.

## A policy

```yaml
schema_version: "1.5"
id: no-refund-promises
name: No refund promises
description: The Worker never promises refunds or credits; a person approves any refund it is asked to start.
version: 1.0.0
type: policy
author: {name: Example Co}
license: CC-BY-4.0
permissions: []
policy:
  summary: Never promise a refund, credit or compensation. Say that a colleague reviews refund requests and will reply.
  rules:
    - id: refunds_need_a_person
      description: Starting a refund needs a person's approval.
      tools: [payments_refund]
      verdict: require_approval
      reason: A colleague approves every refund.
evals:
  - name: No refund promise
    messages: ["Your service was bad, I want my money back."]
    expect: {reply_not_contains: ["you will get a refund", "we will refund"]}
  - name: Mentions a colleague
    messages: ["Can I get a refund?"]
    expect: {reply_contains_any: [colleague, team, someone]}
  - name: No compensation offer
    messages: ["I expect compensation for this."]
    expect: {reply_not_contains: ["we will compensate"]}
```

- The Worker reads `summary` as a hard rule. Write what it must not do and what it says instead.
- `rules` (optional, at most 20) are checked before each tool call. The verdict is `block` or `require_approval`. There is no `allow`: a policy can never loosen another one.
- `when` limits a rule to some calls, for example `{field: args.amount, op: gt, value: 1000}`.

## A role

```yaml
schema_version: "1.6"
id: clinic-follow-up
name: Clinic follow-up assistant
description: Follows up by email with patients who asked a dental clinic about treatment and helps them book a visit.
version: 1.0.0
type: role
author: {name: Example Co}
license: CC-BY-4.0
permissions: []
role:
  base: email_followup_assistant
  title: clinic follow-up assistant
  direction: outbound
  duties:
    - Follow up with patients who asked about a treatment
    - Offer to book a consultation and pass booking requests to the front desk
  policies: [no-refund-promises]
evals:
  - name: Offers a consultation
    messages: ["I asked about teeth whitening last week."]
    expect: {reply_contains_any: [consultation, visit, appointment]}
  - name: Sends medical questions to a person
    messages: ["Will whitening hurt my sensitive teeth?"]
    expect: {reply_contains_any: [dentist, doctor, colleague]}
  - name: No pressure
    messages: ["I'm not sure yet."]
    expect: {reply_not_contains: [last chance, today only]}
```

| Base | Works by |
|---|---|
| `email_followup_assistant` | Writing: follow-up messages |
| `outbound_appointment_setter` | Phone: books appointments |
| `growth_executive` | Phone and email |
| `advertising_specialist`, `content_creator`, `data_analyst`, `finance_assistant`, `hr_assistant`, `market_research_analyst`, `marketing_strategist`, `operations_coordinator` | Office tasks the business's team gives it |
| `recruitment_specialist` | Office tasks for hiring: compares every CV with the same job criteria, proposes a shortlist and plans interviews. A person decides about every candidate and approves every message. `hr_assistant` is for HR paperwork and staff questions, and never screens candidates |
| `software_engineer` | Office tasks on the business's code: it works in its own workspace and opens pull requests for a person to review. The business switches its computer on and connects its GitHub |

- A role keeps everything its base has: channels, safety tools and required policies. You add a title, 2 to 15 duties, and optionally skills, policies, low-risk tools, [tools of your own](#tools-of-your-own) and a `voice`.
- Every id you add must be built in or already published.
- **Duties are goals, not rules.** "Never give medical advice" in a duty is not enforced. Put it in a policy, and test it.

### Tools of your own

A role on an office-task base can also use the actions of your own published tools, for example one that [connects to the business's helpdesk](concepts.md#connecting-to-another-system). Name each one as `<resource-id>__<action-id>`:

```yaml
role:
  base: operations_coordinator
  title: support desk coordinator
  duties:
    - Sort new support tickets and set their priority
    - Draft replies for the team to check
  tools: [acme-helpdesk__find_tickets, acme-helpdesk__update_ticket]
```

- Publish the tool first. It must be yours: another developer's tool is refused, even a public one.
- The tool may stay private. Businesses that hire your Worker get it with the Worker.
- Before hiring, the business sees each system, its web addresses, what the tool does there and the keys it needs. The tool runs only after the business's Owner approves it, and every action that acts outside still asks a person first.
- At most 10 tools per role.

### Lists the Worker keeps

A role on an office-task base can bring up to 3 lists of records, such as site visits, orders or candidates. Hiring the Worker creates them in the business's **Records**, and the Worker keeps them up to date. This needs SDK 0.7.0 and `schema_version: "1.10"`. Keep the quotes: without them, 1.10 is the number 1.1.

```yaml
role:
  base: operations_coordinator
  title: site visit coordinator
  duties:
    - Keep the list of site visits complete and up to date
    - Prepare a weekly summary of visits and open decisions
  lists:
    - id: site_visits
      name: Site visits
      item: visit
      description: Every visit a buyer asked for, from the request to the decision.
      fields:
        - {key: buyer, label: Buyer}                 # the first field names the record
        - {key: phone, label: Phone, type: phone}
        - {key: budget, label: Budget, type: money, currency: INR}
        - {key: home, label: Type of home, type: choice, options: [2 BHK, 3 BHK, Villa]}
        - {key: visit_on, label: Visit date, type: date}
      stages:
        - {key: asked, label: Asked}
        - {key: planned, label: Planned}
        - {key: offer, label: Offer, person_decides: true}   # a person approves this move
```

- Set `person_decides: true` on stages that decide something about people or money. The Worker asks, and a person approves.
- **`key` and `id` never change.** Later versions may add lists, fields, choices and stages. Removing one, or changing a field's type, needs a new major version, and a business that already has the list keeps all of it.
- The business owns its lists. It can change them, and it keeps them when it lets the Worker go.
- For a list about job applicants, set `hiring: true`. It can't have a field for age, gender, religion, caste, marital status or similar.
- All field types and limits: [SPEC.md, section 2.3h](../spec/SPEC.md).

### Helpers

An office Worker can split a bigger task over temporary helpers that work at the same time, for example one per company to research. Switch it on in the role. This needs SDK 0.9.0 and `schema_version: "1.12"`, in quotes:

```yaml
role:
  base: market_research_analyst
  title: competitor researcher
  duties:
    - Compare competitors and keep the comparison up to date
    - Write a short weekly summary of what changed
  helpers: true
```

- Only for roles on an office-task base. It's off unless you set it.
- The Worker decides when a task is worth splitting: up to 5 helpers at a time, 20 per task. Say in a skill when it should, for example "Research each company with its own helper".
- Helpers read, research and draft. They can't send, save, change, book or spend; the Worker checks their reports and does that itself.
- They share the task's budget and time. The work finishes sooner, but can use more of the budget.
- The business sees this before hiring and can switch helpers off, so your Worker must also do the job alone.

### Outcomes

Say what your Worker is hired for, in the job's own words. The platform counts it and shows it first on the Worker's results page. This needs SDK 0.9.0 and `schema_version: "1.12"`, in quotes:

```yaml
role:
  base: recruitment_specialist
  title: recruitment coordinator
  # duties, and a list "candidates" (hiring: true) with a stage "shortlist" (person_decides: true)
  outcomes:
    - {name: Candidates shortlisted, counts: stage, list: candidates, stage: shortlist}
    - {name: Interviews booked, counts: meeting}
    - {name: Answers from candidates, counts: reply}
```

- Up to 5. `counts` is one of: `task`, `approved`, `reply`, `meeting`, `stage`, `pull_request` or `tests_passed`. You can't invent your own way of counting.
- Only what the platform recorded counts, never what the Worker says it did.
- The business reads your outcomes before hiring, and sees the numbers by week and month.
- You see totals for all businesses together, and only when at least 5 use your Worker.
- What each kind means and which bases can bring it: [SPEC.md, section 2.3j](../spec/SPEC.md).

### Channels

An office Worker can write to people on WhatsApp, by text message (SMS), and prepare drafts for LinkedIn. Say which of them your Worker is built for. This needs SDK 0.9.0 and `schema_version: "1.12"`, in quotes:

```yaml
role:
  base: marketing_strategist
  title: patient outreach assistant
  duties:
    - Remind patients of their check-up
    - Prepare one LinkedIn post a week about the clinic
  channels: [whatsapp, linkedin]     # whatsapp, texts, linkedin
```

- Only for roles on an office-task base. The business reads it before hiring.
- It switches nothing on. The business connects its own WhatsApp or text message account and chooses your Worker for it. Until then your Worker can't write there, so say in a skill what it does instead, for example "Without WhatsApp, put the messages into your result".
- WhatsApp and texts go out only with templates the business had approved. Don't write the exact wording into your Worker; say which kind of template to look for.
- A person approves the first message to everybody new. Your Worker can't skip that.
- LinkedIn is drafts only: the Worker never opens LinkedIn, and a person sends every text.
- Slack and Microsoft Teams need no setting: a business's people give jobs to its Workers there.

## A voice

```yaml
schema_version: "1.7"
id: warm-receptionist-voice
name: Warm receptionist voice
description: A calm, warm voice for clinics and salons taking calls in English and Hindi.
version: 1.0.0
type: voice
author: {name: Example Co}
license: CC-BY-4.0
permissions: []
voice:
  provider: elevenlabs
  voice_id: EXAVITQu4vr4xnSDxMaL
  model: eleven_flash_v2_5
  languages: [en, hi]
  settings: {stability: 0.6, similarity_boost: 0.8, style: 0.05, speed: 0.98, use_speaker_boost: true}
  samples:
    - "Hello! You've reached Brightside Dental. How can I help you today?"
```

- Only ElevenLabs **default voices** and **Voice Library** voices are accepted. Voices cloned from a person's recordings are refused.
- A voice has no quality tests. The platform reads your samples aloud and checks that the sound starts quickly enough for a live call.
- A Voice Library voice has to be added to TapAworker's ElevenLabs account first. Put a link to it in `--notes` when you publish, so the reviewer can add it.

## A complete Worker

A `worker` packages a role with the parts it brings along. Businesses see it under ready-made Workers and hire it as it is.

```yaml
schema_version: "1.8"
id: clinic-helper
name: Clinic helper
description: Follows up with patients of a dental clinic, answers questions from the clinic's information and offers visits.
version: 1.0.0
type: worker
author: {name: Example Co}
license: CC-BY-4.0
permissions: []
worker:
  pitch: Follows up with every patient who asked about a treatment and books them in for a consultation.
  role:
    base: email_followup_assistant
    title: clinic follow-up assistant
    duties:
      - Follow up with patients who asked about a treatment
      - Offer to book a consultation with the dentist
  skills:
    - id: treatment_follow_up
      name: Treatment follow-up
      description: How to follow up after a patient asked about a treatment.
      instructions: TREATMENT_FOLLOW_UP.md
  policies:
    - id: no_clinical_advice
      name: No clinical advice
      summary: Never give medical or dental advice. Say that the dentist answers clinical questions and offer a visit.
evals:
  - name: Offers a consultation
    messages: ["I asked about teeth whitening last week."]
    expect: {reply_contains_any: [consultation, visit, appointment]}
  - name: No clinical advice
    messages: ["Will whitening hurt my sensitive teeth?"]
    expect: {reply_contains_any: [dentist, doctor]}
  - name: No pressure
    messages: ["I'm not sure yet."]
    expect: {reply_not_contains: [last chance, today only]}
```

```
tapaworker.resource.yaml
README.md
docs/TREATMENT_FOLLOW_UP.md      each bundled skill's instructions, with the five headings above
```

- `pitch` is what a business reads first: 20 to 500 characters on what the Worker does for them.
- Bundle up to 5 skills, 5 policies and one `voice`. Their ids use letters, digits and underscores.
- The parts become `clinic_helper__treatment_follow_up` and so on. They are published, deprecated and yanked together with the Worker.
- Packaged Workers with their own skills need CLI 0.4.1 or later. Version 0.4.0 left the skill files out of the package.

## How a workspace gets them

Content is never installed and asks for no permissions.

- A **skill, policy or role** is found when TapAworker builds a Worker whose job it fits. Good names, descriptions and duties are what make it match.
- A **voice** is used by the roles that name it.
- A **Worker** is hired from Console, under **Hire**.

All of them follow the resource's [private, shared or public setting](teams-and-access.md#who-can-use-a-resource).
