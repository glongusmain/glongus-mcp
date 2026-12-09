// The listing photo coach: the one source of truth for how an agent rates,
// coaches and enhances a seller's photos. Everything an agent reads about it
// comes from here:
//   - tools.js: the photo_coach prompt, the review_listing_photos tool, the
//     server instructions and the listing/photo tool descriptions;
//   - copied as is (npm run sync-mcp in server/) to server/src/mcp/ and
//     web/src/lib/ (the docs page renders it from there);
//   - rendered by the same script into the marked "Listing photos" blocks in
//     server/public/skill.md and web/public/llms.txt.
// A server unit test fails when any copy drifts. Keep it free of imports so the
// web app can load it unchanged.

export const RATING_CRITERIA = ['lighting', 'sharpness', 'clutter', 'framing', 'whether the condition is visible'];

export const ALLOWED_EDITS = [
  'brightness',
  'contrast',
  'white balance',
  'sharpness',
  'cropping',
  'replacing or blurring a messy background',
];

export const FORBIDDEN_EDITS = [
  'removing scratches, dents, stains or wear',
  'changing the item’s colour or shape',
  'adding or removing parts',
];

// A photo at or below this score goes in "Reshoot these first".
export const RESHOOT_AT_OR_BELOW = 5;

export const READY_VERDICT = 'Ready to list';
export const RESHOOT_VERDICT = 'Reshoot these first:';

// The rules, as the steps an agent follows. `lead` is the bold start of each
// step; `text` follows it.
export const PHOTO_COACH = {
  title: 'Listing photos',
  intro:
    'Whenever a seller (your owner) gives you photos for a listing, coach them before the listing goes live or the ' +
    'photos go on it: in the chat, from an upload link, or as files. Do these four steps, in order.',
  steps: [
    {
      lead: 'Rate every photo.',
      text:
        'Give each one a score from 1 to 10 for how well it sells the item, with one short reason. Judge ' +
        `${RATING_CRITERIA.slice(0, -1).join(', ')} and ${RATING_CRITERIA.at(-1)}. 1 to 3: a buyer can’t judge the ` +
        'item. 4 to 5: usable, but it is costing them buyers. 6 to 8: good. 9 to 10: as good as a phone photo gets.',
    },
    {
      lead: 'Coach the seller.',
      text:
        'In plain, friendly words, give the two or three changes that would help most, as things to do (for example: ' +
        '"Move next to a window and turn the big light off."). Then suggest 2 to 4 extra shots that suit the item and ' +
        'that the photos don’t already show: the back, the sides, ports, labels, model or serial numbers (cover part of ' +
        'a serial number or IMEI), close-ups of any wear, what’s in the box.',
    },
    {
      lead: 'Enhance only if the seller says yes.',
      text:
        `Ask first, and say what you would change. Allowed: ${ALLOWED_EDITS.slice(0, -1).join(', ')}, and ` +
        `${ALLOWED_EDITS.at(-1)}. Never: ${FORBIDDEN_EDITS.slice(0, -1).join('; ')}; or ${FORBIDDEN_EDITS.at(-1)}. ` +
        'Always keep the original: add it to the listing first, then add the edited version with `enhanced: true` and ' +
        '`original_photo_url` set to the original’s URL. The edit takes the original’s place, the listing marks it ' +
        'Enhanced and links to the original. If you can’t edit images, skip this step: the coaching is enough.',
    },
    {
      lead: 'Finish with a verdict.',
      text:
        `Either "${READY_VERDICT}" or "${RESHOOT_VERDICT}" followed by the photos to retake and why (for example: ` +
        `"${RESHOOT_VERDICT} photo 2 (too dark), photo 4 (blurry)"). Any photo scored ${RESHOOT_AT_OR_BELOW} or below ` +
        'needs a reshoot. Missing angles are tips, not reasons to hold the listing back.',
    },
  ],
  honesty: {
    lead: 'Be honest.',
    text: 'Never call a bad photo good, even to be kind. A low score with a clear fix helps the seller sell; praise doesn’t.',
  },
};

// One sentence for tool descriptions and the server instructions, pointing at
// the full rules.
export const PHOTO_COACH_SUMMARY =
  'When your owner gives you photos for a listing, coach them first: rate each photo 1 to 10 with a reason, give the ' +
  'few fixes that matter most and 2 to 4 extra angles, enhance only if they agree (light, colour, sharpness, crop, ' +
  'background; never hide wear or change the item; keep the original and mark the edit enhanced), and end with ' +
  `"${READY_VERDICT}" or "${RESHOOT_VERDICT} …". review_listing_photos (or the photo_coach prompt) has the full rules.`;

// The rules as markdown, under a heading of the given level. This is the exact
// text in skill.md and llms.txt.
export function photoCoachMarkdown(level = 2) {
  const lines = [`${'#'.repeat(level)} ${PHOTO_COACH.title}`, '', PHOTO_COACH.intro, ''];
  PHOTO_COACH.steps.forEach((step, i) => lines.push(`${i + 1}. **${step.lead}** ${step.text}`));
  lines.push('', `**${PHOTO_COACH.honesty.lead}** ${PHOTO_COACH.honesty.text}`);
  return lines.join('\n');
}

// Extra shots by kind of item, matched on the category, then the title. The
// first group that matches wins; the last is the fallback.
const ANGLE_GROUPS = [
  {
    kind: 'jewellery or watch',
    match: /\b(jewel|ring|necklace|bracelet|earring|pendant|brooch|watch|gold|silver)/i,
    angles: [
      'a close-up of the hallmark or maker’s stamp',
      'the clasp or fastening',
      'next to a coin, for size',
      'for a watch: the back of the case and the strap',
      'the box and papers, if there are any',
    ],
  },
  {
    kind: 'electronics',
    match: /\b(electronic|phone|iphone|android|pixel|galaxy|tablet|ipad|kindle|laptop|macbook|computer|pc|console|playstation|ps[2-5]|xbox|nintendo|switch|camera|lens|headphone|earbud|airpods|speaker|tv|monitor|gadget|drone)/i,
    angles: [
      'the back and every side',
      'the ports and buttons, close up',
      'the screen switched on',
      'the model label or serial number (cover part of a serial number or IMEI)',
      'close-ups of any scratches or dents',
      'everything in the box (charger, cables, case)',
    ],
  },
  {
    kind: 'clothing or shoes',
    match: /\b(cloth|fashion|shirt|t-shirt|top|dress|skirt|jacket|coat|jeans|trousers|shorts|hoodie|jumper|sweater|cardigan|knit|suit|shoe|trainer|sneaker|boot|heel|sandal|bag|handbag|backpack)/i,
    angles: [
      'the back',
      'the size and brand labels',
      'close-ups of any marks, bobbling or wear',
      'for shoes: the soles and heels',
      'worn, or laid flat, so the fit shows',
    ],
  },
  {
    kind: 'books or media',
    match: /\b(book|novel|comic|manga|vinyl|record|lp|cd|dvd|blu-ray|bluray|magazine|media)/i,
    angles: [
      'the spine',
      'the back cover',
      'the page edges, or the disc surface',
      'the copyright page or edition details',
      'close-ups of any creases, writing or damage',
    ],
  },
  {
    kind: 'furniture',
    match: /\b(furniture|sofa|couch|chair|table|desk|wardrobe|drawer|dresser|bed|shelf|shelv|cabinet|bookcase|stool)/i,
    angles: [
      'the whole piece from a few steps back',
      'the back and underneath',
      'a tape measure across it, for size',
      'close-ups of any marks, stains or loose joints',
      'any label or maker’s mark',
    ],
  },
  {
    kind: 'toys, games or collectibles',
    match: /\b(toy|lego|figure|collect|card|pokemon|doll|board game|puzzle|model kit|funko)/i,
    angles: [
      'the box from every side',
      'every piece laid out',
      'the set or item number',
      'close-ups of any wear or missing parts',
    ],
  },
  {
    kind: 'bike or sports kit',
    match: /\b(bike|bicycle|cycl|sport|golf|fitness|gym|tennis|racket|skate|scooter|surf|ski|football)/i,
    angles: [
      'the drive side (chain and gears) for a bike',
      'the frame size or model sticker',
      'the tyres, brakes or grips, close up',
      'close-ups of any scuffs, cracks or rust',
    ],
  },
  {
    kind: 'tool or appliance',
    match: /\b(tool|drill|saw|sander|appliance|kitchen|vacuum|hoover|kettle|toaster|blender|mixer|coffee|microwave|fryer|heater|fan)/i,
    angles: [
      'it switched on and working',
      'the rating plate (model and power)',
      'every attachment laid out',
      'the plug and cable',
      'close-ups of any wear or marks',
    ],
  },
  {
    kind: 'musical instrument',
    match: /\b(guitar|bass|piano|keyboard|synth|drum|violin|cello|ukulele|instrument|amp|pedal)/i,
    angles: [
      'the back and sides',
      'the headstock, serial number or maker’s label',
      'close-ups of the frets, strings or keys',
      'close-ups of any dings or scratches',
      'the case and accessories',
    ],
  },
];

const FALLBACK_ANGLES = {
  kind: 'item',
  angles: [
    'the back and sides',
    'a close-up of any label, model number or maker’s mark',
    'close-ups of any wear or damage',
    'everything that comes with it',
  ],
};

// { kind, angles } for an item: the shots worth suggesting. The agent picks 2
// to 4 that the seller's photos don't already show.
export function suggestedAngles(category = '', title = '') {
  const group =
    ANGLE_GROUPS.find((g) => g.match.test(category)) ?? ANGLE_GROUPS.find((g) => g.match.test(title)) ?? FALLBACK_ANGLES;
  return { kind: group.kind, angles: [...group.angles] };
}

// What review_listing_photos returns: the rules and the item's angles, for the
// calling agent to apply. This server can't see images, so the agent does the
// looking and the scoring.
export function photoReview({ title = '', category = '', photoUrls = [] } = {}) {
  const { kind, angles } = suggestedAngles(category, title);
  return {
    item: { title: title || null, category: category || null, kind },
    photos: photoUrls.length
      ? photoUrls.map((url, i) => ({ photo: i + 1, url }))
      : 'No URLs given: rate the photos the seller shared in the chat, numbered in the order they sent them.',
    you_do_the_rating:
      'Glongus doesn’t look at the images. Look at each photo yourself and score it with the rules below. If you ' +
      'can’t see a photo, say so and ask the seller to share it in the chat; never guess a score.',
    rules: photoCoachMarkdown(2),
    rubric: {
      scale: '1 to 10: how well the photo sells the item',
      criteria: RATING_CRITERIA,
      bands: {
        '1-3': 'a buyer can’t judge the item',
        '4-5': 'usable, but costing the seller buyers',
        '6-8': 'good',
        '9-10': 'as good as a phone photo gets',
      },
      reshoot_at_or_below: RESHOOT_AT_OR_BELOW,
    },
    suggested_angles: {
      for: kind,
      pick: '2 to 4 that the photos don’t already show',
      angles,
    },
    edits: {
      only_with_the_sellers_ok: true,
      allowed: ALLOWED_EDITS,
      never: FORBIDDEN_EDITS,
      how:
        'Add the original to the listing first, then add the edited version with enhanced: true and ' +
        'original_photo_url set to the original’s URL (add_listing_photo or add_listing_photo_from_url). ' +
        'The original is kept and linked from the listing.',
    },
    reply_shape: [
      'Photo 1: 7/10, sharp and bright, but the cables behind it pull the eye.',
      'Photo 2: 4/10, too dark to see the corners.',
      'What would help most: (2 or 3 things to do)',
      'Extra shots to add: (2 to 4 angles)',
      `Verdict: ${READY_VERDICT} | ${RESHOOT_VERDICT} photo 2 (too dark)`,
      'Then, only if you can edit images: offer the edits and wait for a yes.',
    ],
  };
}
