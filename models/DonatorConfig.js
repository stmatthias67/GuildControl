'use strict';

// Donator-Stufen und Zahlungswege. Schema identisch in WEB lib/models/DonatorConfig.ts (Web schreibt, Bot liest).
const { Schema, model } = require('mongoose');

const DonatorTierSchema = new Schema({
  key: { type: String, required: true },
  label: { type: String, required: true },
  roleId: { type: String, default: null },
  perks: { type: [String], default: [] },
  recommendedAmount: { type: Number, default: 0 }, // Euro
}, { _id: false });

const PaymentMethodSchema = new Schema({
  id: { type: String, required: true },
  name: { type: String, required: true },
  linkOrDetails: { type: String, default: '' },
  note: { type: String, default: '' },
}, { _id: false });

const DonatorConfigSchema = new Schema({
  guildId: { type: String, required: true, unique: true, index: true },
  tiers: {
    type: [DonatorTierSchema],
    default: [
      { key: 'bronze', label: 'Bronze', roleId: null, perks: [], recommendedAmount: 0 },
      { key: 'silber', label: 'Silber', roleId: null, perks: [], recommendedAmount: 0 },
      { key: 'gold', label: 'Gold', roleId: null, perks: [], recommendedAmount: 0 },
      { key: 'platin', label: 'Platin', roleId: null, perks: [], recommendedAmount: 0 },
    ],
  },
  paymentMethods: { type: [PaymentMethodSchema], default: [] },
  setupDone: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = model('DonatorConfig', DonatorConfigSchema, 'donatorConfig');
