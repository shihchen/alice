import { tool } from './registry.js';

tool({
  name: 'note',
  label: 'Note',
  about: 'Write a note on this step.',
  kind: 'text',
  async run({ input }) {
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (text === '') throw new Error('the note is empty');
    return { text };
  },
});
