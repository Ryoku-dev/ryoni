# Conversations in Ryoni

Press **Ctrl+N** to start a conversation. New chats start with **Full access**. This allows local file edits and commands without asking. Choose **Ask for approval** in the composer before sending if you want to review each action. Choose **Ryoni** and a connected model. To work on code, select a project under the composer. Ask a question like “Where does this menu return focus after Escape?” and follow the file links in the reply.

Choose **Start chat** to draft your first message without sending it. Look for **Draft** in the sidebar or search for a phrase you typed. You can switch chats or reopen Ryoni and keep writing with the same project, model and access. Clearing the only draft before sending removes the empty conversation on the next engine restart.

**Ctrl+K** finds chats, bots and actions. Try a phrase from an unfinished draft to find the conversation you left open. Inside **Settings**, press **/** to search, use the arrow keys to move through matches, and press **Enter** to open one.

## Read, review and follow up

- Expand the work summary to see the steps behind an answer. For a proposed edit, review the file and changes before choosing whether to allow it. Open **Changes** after the edit to examine the diff. Select a line number to bring that location into the draft.
- Use the controls on a code block to wrap, expand or copy it. A long block can also be saved as a file: Ryoni asks where, and suggests a name from the block's language. **Settings → Chat** has a live preview of text size, spacing, code wrapping and completed work.
- **Reuse prompt** brings a previous request back to the composer. Select part of an answer to quote just that passage. **Discuss with a bot** opens a draft with the excerpt. Check the recipient and text before sending.
- A long paste, over 1,500 characters or 15 lines, folds into a chip that shows its first line and size. The model still reads all of it. Select the chip to read it, remove it or turn it back into text. **Ctrl+Shift+V** pastes in place instead. A paste that would take the draft over 24,000 characters is attached as a file. A file or folder copied in a file manager and pasted goes in as a drop of it does: a picture as a picture, anything else as a file or folder for the model to read.
- A sent request shows its pastes as chips too, and a long typed request folds to its first lines with **Show more**.
- If typing or a quote takes the draft over 24,000 characters, Ryoni keeps the full text in the composer and shows how much to shorten it.
- Answers set LaTeX as formulas and draw a `mermaid` code block as a diagram. **Preview** on an `html` or `svg` code block shows the page in place, in a frame with no network access. **Copy table** on a table copies it for a spreadsheet.
- A command step shows what the command printed: the last 4,000 characters, with secrets masked. It follows the newest line while the command runs.
- A dot in the chat list marks a chat whose answer arrived while you had another one open. **Ctrl+/** lists the keyboard shortcuts, in bot conversations too.
- An answer that read web pages closes with **Sources**, the pages it opened, and a paragraph that names one of them carries a numbered chip. A bot's reply keeps them after it is saved.
- **Ctrl+K** also searches what was said. Type three letters or more to list the chats where the words appear, with the line around them, and open the chat at that message. The search reads the newest chats first for a few seconds, and says so when older ones were left out.
- The ring in a project chat's header shows how full the model's context is. It turns amber at 75% and red at 90%.
- **Shift+Enter** on a list line starts the next item, and on an empty item ends the list. Typing a backtick or an asterisk over selected text wraps it. A backtick over several lines makes a code block. Pasting a web address over selected words makes them a link, and **Ctrl+Shift+V** pastes it as plain text instead.
- **Pin chat** in a chat's menu keeps it at the top of the list. A pinned chat is never settled by itself. **Ctrl+click** or **Shift+click** picks several chats to settle or delete together.
- After a turn that changed files, **Undo changes** under the answer puts the project folder back as it was before your last message, and **Redo changes** brings the changes again. It lists the files first. It needs a Git repository, and leaves out ignored files and new files over 5 MB.
- In **Changes**, **Commit** takes a message and the files you leave ticked, and **Push** sends the branch. Push never forces. The spark beside the message asks the chat's model to write it from the ticked files: the chat shows neither the question nor the answer, lines that look like a key or a password are left out, and you can edit the line before you commit. In an OMP chat a second OMP on the chat's model writes it, with no tools and nothing saved. A second click on the spark stops the wait and gives the line back. **Revert** on a change of an edited file takes that change out, the arrow in the file's header reverts the whole file, and **Undo** in the note puts it back. On a new file the arrow removes it, and on a deleted file it restores it. A new file over 5 MB is left alone. When Git refuses a commit or a push, its own words stay in the panel, and **Ask the chat** puts them in the message box for you to send.
- While a project chat answers, **Enter** steers: the model reads your message after its next step, in the same turn. **Alt+Enter** queues it for the next turn instead, and the arrow beside the button swaps the two or interrupts the reply. A message with pictures or mentions waits and sends itself when the reply ends. A model or harness picked while a reply runs takes over when it ends, and the thinking level changes at once. A bot conversation hands what you send to the running reply too: the bot reads it at its next step, and the message moves from the queue into the conversation at that point. If the reply ends first, the message is sent right after it. Until the bot has read it you can edit or remove it. A reply to a routine or a handed task is not redirected this way: a message sent then waits for the next turn. A message with files or pictures waits until the reply ends, and a model picked meanwhile is used from the next reply. **Send now** on the first queued message stops the reply and sends that message at once. A bot reply that is stopped keeps the words it had written. The pencil on a queued message, in a project chat or a bot conversation, takes it back into the composer to change it. **Esc** in the composer stops the reply; a menu that is open takes the key first. A stopped reply in a project chat is marked **Stopped** with **Continue** beside it, and stays marked when you open the chat again, until you send something.
- **Try again** on a bot's newest reply sends the same request again. The copy button in a bot conversation's header also copies the whole conversation as Markdown. Type **/** in a bot conversation for its commands: `/goal`, `/new`, `/model`, `/remember`, `/copy` and `/hotkeys`.
- If Ryoni restarts while a chat or a bot is answering, the chat says so under your message. **Retry**, or **Try again** in a bot conversation, sends it once more. Ryoni never restarts the turn by itself, because a command could then run twice. A goal and its subagents do go on by themselves.
- The volume button reads a reply aloud locally with eSpeak NG when installed. In a bot conversation, the headphones turn on spoken replies for that chat. Set the voice in **Settings → Voice** or override it in **Bot settings → Voice**.
- The microphone turns speech into draft text. Check **Settings → Voice → Transcribe with** before recording. **On this device** uses local transcription. A remote destination sends audio to that host or provider.

## Give a bot a job

1. Choose **Create a bot** at welcome or **Bots → New bot**. Pick a role or start from scratch. Ryoni gives your bot a private folder and its own chat memory. Choose a project if you want it to work in that directory. Conversations and notes stay in the bot’s folder.
2. New bots inherit the shared model, initially **Ryoku Ember** while your plan includes it and **Ryoni Auto** otherwise, and start with **Full access**. You can choose a different model and access when creating a bot. Bots run on Ryoni's own harness, so the model list for a bot shows Ryoni models only. A bot that an earlier version ran on OMP or another agent moved to Ryoni once and continues with its earlier conversation; the bot's chat says so once, and the old choice is kept. Leave **Start work immediately** off to open the first message as a draft. Turn it on to give the bot a goal as soon as you create it.
3. Open **Bot home** to change the model or access, edit memory, schedule work or look through the bot’s files. Check **Inbox** for decisions that need your attention.
4. Bookmark a useful reply. **Bot home → Library** searches that bot’s conversations and filters saved replies and outputs. Pick a result to reopen the original conversation. A bookmark points to that reply and stays out of the bot’s prompts.

![Reviewing a menu with Scout in Ryoni](bot-chat.png)

### Start a goal in chat

Click **New goal** in a Ryoni chat or type `/goal` followed by the outcome. In **Bots**, open a bot’s chat and choose **New goal** to work with that bot. Leave the choice automatic if you want Ryoni to find or create a suitable helper. A goal in a project chat uses that project. The goal editor keeps the regular chat draft separate.

Ryoni assigns the work, checks the report against the request, and can return incomplete work for another pass. Answer questions in the original chat, pause or resume work, or open the card for a detailed timeline. **Inbox** also shows pending decisions. For a previous result, choose **Bots → Bot tools → Work history**. **Teams and plans** has shared conversations, deadlines and spending limits.

When a bot asks a question, the composer switches to **Replying to** that bot. If you’re already writing a message, choose **Reply** when ready. Press **Esc** to return to your draft. If the engine stops during work, check what the bot changed before retrying. A retry during review checks the saved result again.

You can also ask the chat about the app, your bots and current work. For example, “Which bots are waiting for me?” or “What did the reviewer finish here?”

### Hand work to a bot

Select a passage in a reply and choose **Discuss with a bot → Assign a task**. Edit the excerpt, describe the result you want and choose a worker. To include the current project folder, check its path before you assign the task. The worker gets the brief and excerpt. Controller reviews the result.

To start from your own message in a bot chat, choose **Create task from message** and check the text, worker and project. Your draft in Work history stays separate. For recurring work, **Schedule this prompt** opens an editable schedule. You can set a time and create a worker from **Schedule** even on a new workspace.

Follow the task in the original chat. Open it for details, answer a question or request a change. **Quote result** adds the report to the current draft for review. Dismissing the result keeps it in **Work history**.

### Teach just this bot

Try “Please remember that I like a one-line summary before the details.” In a direct conversation a bot with the memory tool can propose a note. Edit the suggestion and select **Save note**, or skip it. You can also use **Save to bot memory** on a message or selected passage yourself.

Each bot has a separate `MEMORY.md` in its workspace on the engine host. Renaming keeps notes. Duplicating starts with empty memory. A proposed note can contain up to 600 characters. The memory document holds 12,000 characters. **Bot home → Memory** lets you inspect, edit or clear it. Notes in **Settings → Memory** have a wider audience.

### What Ryoni learns by itself

Ryoni looks back at a chat after about ten messages, or once it has been quiet for ten minutes. It keeps lasting facts, decisions, finished work and the steps of a task that worked out. Each change shows as one line under the answer it came from, with **Undo**. **Settings → Memory** holds everything it saved: notes about you, notes and a work journal for each project, the skills it wrote and the recent changes. You can edit all of it, and turn off **Learn from chats** there.

| Include notes in prompts | Where Ryoni adds this bot’s notes |
| --- | --- |
| Direct chats only | Direct conversations with you. This is the default for new bots. |
| Chats and tasks | Also tasks and scheduled runs. Older bots without a preference retain this behavior. |
| Off | Notes remain on disk and are omitted from new prompts. |

Ryoni omits personal bot notes from shared team and connector prompts. These controls govern what Ryoni adds automatically. Tools with file access can still read files. Editing or clearing a note leaves earlier chat messages and provider history intact. Keep passwords and keys out of messages and memory.

No separate memory service is required. The selected model receives the notes included in its prompt. For local processing, choose a local model on a local workspace and check the tools and transcription settings you enable. **Ryoni Auto** can route requests among your configured providers. **Ryoku Ember** is a separate model that works in Ryoni and Ryoku only.

## Browse together

Select **Chat browser** in a project chat or in the bot composer. Open a page or ask the agent to use the browser. The status shows who has control.

1. Choose **Take control** before interacting with a page yourself. Use **Browser options** to send Tab, Shift+Tab, Space or Escape to the page. Pressing Escape on your own keyboard returns focus to Ryoni.
2. Use **Annotate element** to mark a specific control and explain the change. Add the screenshot to the draft and inspect it before sending. Check for private content in the entire frame.
3. Choose **Return control** to let the agent continue or **End browser session** to close the session.

**Settings → Browser & desktop** manages agent access, automatic opening and the default viewport. The separate OMP options apply to OMP tools.

## Share a screen or start a desktop task

Open **Side panel → Desktop**. For a local preview, choose a window or display. **Add to chat** takes a single frame and adds it to the draft. Use **Stop preview** to end the stream.

With [Oni Vision](../README.md) turned on, **New task** has Oni use this computer. Review the instruction and model. Oni sees the whole screen, even when the preview shows a single window, unless you limit it to one app in **Settings → Oni Vision**. Close sensitive content first. Fallback to other listed models is optional. A selected pool such as Ryoni Auto still uses its own provider order.

As it comes, Oni never makes the press that sends, pays, posts, deletes or signs in. It prepares everything, says what is ready and which button to press, and shows the button. After you press it, it reads the screen and goes on. **Done** tells it when it did not notice; **No** leaves it undone. Saving a file that runs by itself later, such as `~/.bashrc`, an autostart entry or a systemd unit, is yours as well. A step it cannot tell apart from one of these is yours too. In a terminal it asks before a command that only reads, and leaves Enter to you for any other. It never types passwords or card numbers.

Closing the panel leaves a task running. Open **Vision** in the left rail to pause, answer a question, resume or stop it from another chat. Copy the result there, or open **Desktop** in the destination conversation to quote the result into its draft.

## Ask Oni about a passage

On a local desktop with [Oni Helper](https://github.com/Ryoku-dev/oni-helper) installed, choose its model and enable it in **Settings → Oni Helper**. Select text in a reply, choose **Ask Oni**, review the selection and question, then submit. Copy the answer or add it to your draft. You can also press **Ctrl+K** and search for **Open Oni Helper**. Outside Ryoni, use **Super + Alt + Space** with the Ryoku shortcuts installed.
