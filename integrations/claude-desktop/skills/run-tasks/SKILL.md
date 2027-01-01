---
name: run-tasks
description: Hands waiting Job Applier tasks to worker agents. Use when a notice says that Job Applier tasks are waiting or that there is something for the person, or when asked to run Job Applier tasks.
---

Job Applier has tasks waiting. Hand each one to its own worker and do no task work in this thread.

1. Call the `list_tasks` tool of the `tasks` server from the Job Applier plugin. It returns task IDs and kinds only. If the answer also has `next`, do what it says, once the agents are started. If there are no tasks and no `next`, stop.
2. Start one agent for each task ID, chosen by its kind. The whole prompt is `Task ID: <the ID>`. Add nothing else.
   - `text`: `job-applier:worker`
   - `connector.gmail.read`: `job-applier:mail-reader`
   - `connector.calendar.read`: `job-applier:scheduler`
   - `connector.gmail.send`: `job-applier:mail-sender`. Start it once for a task and never a second time, even if the task still shows as waiting.
   - `browser.read` and `browser.act`: `job-applier:browser-worker`
   - Any other kind: leave it and say that the plugin needs an update.
3. Start the agents together, in one message and in the background, up to ten at a time. Tasks do not depend on each other, so never hold one back for another. Job Applier lists only as many browser tasks as may run at once and refuses a claim for any other, so start one `job-applier:browser-worker` for each one listed and no more.
4. Each time an agent finishes, list again and start one for every task that is waiting and has no agent yet. Do not wait for the others. A task can still be listed just after its agent started: never start a second agent for it while the first one runs. If a task you already handed out twice is still waiting, leave it and say so.
5. End your turn with one short line: how many workers finished.

Never call `claim_task`, `task_step`, `submit_result` or `release_task` here. They belong to the workers, and a claim made here would put the task's text into this thread. Do not ask a worker what its task said, and do not finish a worker's task yourself.
