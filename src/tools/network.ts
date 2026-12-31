import { tool } from './registry.js';

tool({
  name: 'network',
  label: 'Network',
  about: 'Record the API calls that the test windows make during this step.',
  kind: 'switch',
  async beforeStep({ live }) {
    live.session.startRecording();
  },
  async afterStep({ live, fileName }) {
    const calls = await live.session.stopRecording();
    if (calls.length === 0) return { summary: 'no API call during this step' };
    const name = fileName('network.json');
    live.log.saveText(name, JSON.stringify(calls, null, 1));
    const failed = calls.filter((c) => c.status === undefined || c.status >= 400).length;
    return { files: [name], summary: `${calls.length} API call(s), ${failed} refused or failed` };
  },
});
