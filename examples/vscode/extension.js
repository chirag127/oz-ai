// VS Code extension: keys in SecretStorage, everything else in the ozAi.* settings.
const vscode = require('vscode');

async function activate(context) {
  const { AI_THIRD_PARTY_NOTICE, createVscodeClient, setVscodeKey } = await import('@chirag127/oz-ai/vscode');
  const ai = createVscodeClient({ secrets: context.secrets, workspace: vscode.workspace });
  context.subscriptions.push({ dispose: () => ai.close() });

  context.subscriptions.push(
    vscode.commands.registerCommand('ozAi.setKey', async () => {
      const id = await vscode.window.showInputBox({ prompt: 'Provider id, for example groq' });
      if (!id) return;
      const key = await vscode.window.showInputBox({ prompt: `API key for ${id} (empty removes it)`, password: true });
      if (key !== undefined) await setVscodeKey(context.secrets, id, key);
    }),
    vscode.commands.registerCommand('ozAi.ask', async () => {
      const prompt = await vscode.window.showInputBox({ prompt: 'Ask', placeHolder: AI_THIRD_PARTY_NOTICE });
      if (!prompt) return;
      const channel = vscode.window.createOutputChannel('oz-ai');
      channel.show(true);
      const stream = ai.chat({ messages: [{ role: 'user', content: prompt }] });
      try {
        for await (const delta of stream) channel.append(delta.content);
        channel.appendLine(`\n(answered by ${stream.provider})`);
      } catch (err) {
        channel.appendLine(`\n${err.message}`);
      }
    }),
  );
}

module.exports = { activate, deactivate() {} };
