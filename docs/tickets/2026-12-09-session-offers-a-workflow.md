---
title: A plain session notices design talk and offers to switch into a workflow
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/5
found: 2026-12-09, raised by the user while discussing how sessions and features differ
---

## Now

You choose the kind of work before you start. **New session** (`web/src/components/NewSessionForm.tsx`) opens one Claude conversation in a folder you pick, with no stages, no clone and no branch. **New feature** (`web/src/components/feature/NewFeatureForm.tsx`) starts the managed workflow: a requirements chat, then planning, then a run of tasks in a clone under `~/.sennit/clones/<project>/<slug>`. The two only meet through the new-session folder picker, which can open a feature's clone.

Once a conversation is under way, it can't become a feature, and none of what was said carries over.

## Why

The user pictured it the other way round: a session is where work starts, and it evolves on its own into a feature, a research spike, a hand-driven coding session, or simply stays a chat. The kind of work comes out of the conversation; it isn't chosen up front. Built as two entry points because part 2 designed the feature workflow on its own (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`).

## Want

To be designed with the user before building. The user's starting idea, modelled on how the superpowers brainstorming skill notices that someone wants to design something:

When a plain session sees the person starting to design something, it offers a choice, each option with a one-line explanation. For example:

> Since we're beginning to design something, how would you like to proceed?
>
> - **A) Native** – stay in this chat session without Sennit workflows
> - **B) Research** – switch to a workflow that produces research artifacts
> - **C) Feature** – switch to the structured workflow for designing and building a new feature

Choosing A carries on as today, and the session shouldn't ask again over and over. Choosing B or C turns the conversation into the start of that workflow, keeping what has been said so far.

## Notes

Questions to settle in design:

- **Who notices.** Sennit's own prompt appended to plain sessions, a Sennit tool Claude can call to offer the choice (shown as a card or buttons in the chat, not just text), or a check Sennit runs on the conversation. A tool with a gate fits the house rule that automatic actions are per-person gates (auto / ask / off); off means never offer.
- **How the conversation carries over.** Hand the existing session the requirements tools and make it the feature's requirements chat, or start a new requirements chat seeded with a summary or transcript of this one. The first keeps context but mixes in whatever the session did before; the second is cleaner.
- **The folder.** A feature gets its clone in `prepare`, before any code is written. If the session already changed files in the person's checkout, those changes either move to the clone or stay put. Decide which, and say so in the offer.
- **Research is a new kind of work.** No research workflow exists yet. Its output is a findings document, not a branch; where it lives follows the rule that artifacts stay out of the person's repo (memory: artifacts stay local).
- **Not too eager.** When to offer: on the first sign of design talk, or only when it is clear. How to avoid asking in every session, and whether a session remembers it was told "Native".
- **Generic, not ours.** This is for colleagues' projects, not just how Sennit is built; the wording and the options should make sense to someone who has never seen superpowers.
- Long run: this could let "New session" and "New feature" become one **New** button, with the kind of work decided later.
