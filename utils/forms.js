'use strict';

/** Discord-Formulare aus Fragen im Dashboard, für Tickets und Giveaways. */

const { FileUploadBuilder, LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');

/** Fragen aus dem Dashboard als Felder eines Discord-Formulars. */
function buildForm(customId, title, questions) {
  return new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45)).addLabelComponents(questions.slice(0, 5).map((q, i) => {
    const label = new LabelBuilder().setLabel(q.label.slice(0, 45) || `Frage ${i + 1}`);
    const id = `q${i}`;
    if (q.type === 'file') return label.setFileUploadComponent(new FileUploadBuilder().setCustomId(id).setMinValues(q.required ? 1 : 0).setMaxValues(5).setRequired(q.required));
    if (q.type === 'select' && q.options.length) {
      const options = [...new Set(q.options.map((o) => o.slice(0, 100)))].slice(0, 25);
      return label.setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId(id).setRequired(q.required).addOptions(options.map((o) => ({ label: o, value: o }))));
    }
    const input = new TextInputBuilder().setCustomId(id).setRequired(q.required).setMaxLength(1000)
      .setStyle(q.type === 'long' ? TextInputStyle.Paragraph : TextInputStyle.Short);
    if (q.placeholder) input.setPlaceholder(q.placeholder.slice(0, 100));
    return label.setTextInputComponent(input);
  }));
}

function readForm(fields, questions) {
  const files = [];
  const answers = questions.slice(0, 5).map((q, i) => {
    const id = `q${i}`;
    let value = '';
    if (!fields.fields.has(id)) return { label: q.label, value }; // Formular wurde zwischendurch geändert
    if (q.type === 'file') {
      const uploads = [...(fields.getUploadedFiles(id)?.values() ?? [])];
      files.push(...uploads.map((f) => ({ attachment: f.url, name: f.name })));
      value = uploads.map((f) => `📎 ${f.name}`).join('\n');
    } else {
      value = q.type === 'select' && q.options.length ? fields.getStringSelectValues(id).join(', ') : fields.getTextInputValue(id);
    }
    return { label: q.label, value };
  });
  return { answers, files };
}

module.exports = { buildForm, readForm };
