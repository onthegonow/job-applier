---
name: run-tasks
description: Hands waiting Job Applier tasks to worker agents. Use when a notice says that Job Applier tasks are waiting, or when asked to run Job Applier tasks.
---

Job Applier has text tasks waiting. Hand each one to its own worker and do no task work in this thread.

1. Call the `list_tasks` tool of the `tasks` server from the Job Applier plugin. It returns task IDs and kinds only. If there are none, stop.
2. Start one `job-applier:worker` agent for each task ID, up to five at a time. The whole prompt is `Task ID: <the ID>`. Add nothing else.
3. When they finish, list again and start workers for tasks still waiting. If a task you already handed out twice is still waiting, leave it and say so.
4. End your turn with one short line: how many workers finished.

Never call `claim_task`, `submit_result` or `release_task` here. They belong to the workers, and a claim made here would put the task's text into this thread. Do not ask a worker what its task said.
