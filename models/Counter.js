'use strict';
const { Schema, model } = require('mongoose');

// Fortlaufende Nummern je Server, z. B. "<guildId>:case". Identisch zu lib/models/Counter.ts im Web-Repo.
const CounterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } });

CounterSchema.statics.next = async function next(key) {
  const doc = await this.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return doc.seq;
};

module.exports = model('Counter', CounterSchema, 'counters');
