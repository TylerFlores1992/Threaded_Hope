/**
 * Store-wide branding & content.
 * ── EDIT HERE ── to change store name, tagline, Scripture line, contact info,
 * and social links. Nothing else needs to change to re-brand the site.
 */
export const store = {
  name: "Threaded Hope",
  shortName: "Threaded Hope",
  tagline: "Stitching a little hope into every thread.",
  heroSubtitle:
    "Handmade pieces made with care, love, and a whole lot of hope — from bags and pouches to keychains and gifts, each one has its own story.",
  newsletterPitch:
    "Join our Threaded Hope community — be the first to hear about our newest products & offers.",

  // The verse the brand is named for.
  scripture: {
    text: "“Be joyful in hope, patient in affliction, persistent in prayer.”",
    reference: "Romans 12:12",
  },

  contact: {
    email: "Melinda@threaded-hope.com",
    phone: "",
    location: "Handmade in the USA",
  },

  /**
   * How someone can settle an invoice raised from Record a sale. These are
   * personal handles, shown only in the invoice email — never on the website.
   * Leave a handle blank to drop that option from the email.
   */
  payments: {
    venmoHandle: "melinda-flores-5",
    zellePhone: "805-404-7195",
    /** The name their bank shows for the Zelle number, so they know it's right. */
    zelleName: "Melinda Flores",
    acceptsCash: true,
  },

  socials: {
    instagram: "https://instagram.com/threaded_hope_",
    instagramHandle: "threaded_hope_",
    facebook: "",
    pinterest: "",
  },

  shipping: {
    freeThreshold: 60, // free shipping at this US$ subtotal or above
    flatRate: 4.5,
  },

  // Return / ship-FROM address used when buying carrier labels (Shippo).
  shipFrom: {
    name: "Threaded Hope",
    street1: "2179 Belhaven Ave",
    street2: "",
    city: "Simi Valley",
    state: "CA",
    zip: "93063",
    country: "US",
    phone: "8054047195",
    email: "Melinda@threaded-hope.com",
  },
};

export type Store = typeof store;
