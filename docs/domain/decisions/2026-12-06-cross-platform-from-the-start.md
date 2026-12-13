---
status: active
decided-by: user
summary: Sennit supports macOS, Linux and Windows equally from the start; none is an afterthought.
terms: Tool gate, Local store
---

# Cross-platform from the start

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Users and constraints) notes that the user develops on Windows while most colleagues use macOS or Linux and only a few use Windows.

Decision: design and build for macOS, Linux and Windows equally from the first line. Behaviour that differs per operating system (finding and starting the agent program, stopping a session's child processes, matching tool gates against each shell, comparing paths, locating the local store) is handled per platform, not fixed up later.

Why: most colleagues use macOS or Linux, and the overview says never to treat macOS or Linux as an afterthought. Derived, not stated: retrofitting a platform later would mean reworking process handling, paths and gate matching throughout. The trade-off is slower early progress on the developer's own platform in exchange for no platform being second class.
