---
status: active
decided-by: user
summary: A live plugin does its own work through abilities Sennit gives it, rather than handing the person's input to an agent to carry out.
terms: Live plugin
---

# Live plugins act themselves

Context: while designing live plugins on 2026-12-13, two ways for an interactive plugin to act were weighed. In the first, the plugin only shows data and passes the person's input to a session, and the agent does the work with its normal tools, so existing gates cover every write. In the second, Sennit gives the plugin abilities (such as reading or writing files) and the plugin's own code does the work.

Decision: a live plugin acts itself, through abilities Sennit gives it. It does not depend on an agent to carry out what the person asked of it.

Why: the user, stated on 2026-12-13: a tool an agent builds runs the same way every time, and a bug in it can be found and fixed, while asking an agent to do the work gives no guarantee it is done the same way twice. A plugin that only asks an agent to run scripts it ships is the same thing with extra steps. Live plugins are tools a person builds for themselves, not a marketplace of other people's code.
