// Example games shown to the AI players, so their hints look like people's: mostly one word, a mix of
// lowercase and capitals, with references, jokes and the odd short phrase.
//
// Rules for editing:
// - Words must not be in the game's word list (server/src/words.js), or an example could hand a model
//   the hints for a word it is playing. Don't use the words or hints of the human games in Supabase
//   either: those are the test set for the classifier.
// - Players are numbered in turn order. `larper` is the larper's number; their hints are written as
//   they'd type them, knowing only the category.
// - Each hint is at most 25 characters, and an innocent's hint can't contain the word.
// - `outcome` is 'caught' or 'not caught'. `guess` is the caught larper's guess at the word.
// - The simulator checks these rules when it starts. Bump PROMPT_VERSION in agent.js after changing
//   the games, so games played with different examples can be told apart.

export const EXAMPLE_GAMES = [
  {
    category: 'Animals',
    word: 'otter',
    larper: 3,
    rounds: [
      ['holding hands', 'River', 'cute', 'Rocks'],
      ['kelp', 'Monterey', 'swimming', 'TikTok'],
    ],
    outcome: 'not caught',
  },
  {
    category: 'Food',
    word: 'churros',
    larper: 2,
    rounds: [
      ['Mexican', 'delicious', 'Cinnamon'],
      ['Disneyland', 'dessert', 'Dip'],
    ],
    outcome: 'caught',
    guess: 'cinnamon roll',
  },
  {
    category: 'Places',
    word: 'food court',
    larper: 1,
    rounds: [
      ['Busy', 'mall', 'variety', 'Trays', 'teenagers'],
      ['Noisy', 'eating', 'pretzels', 'Sticky', 'escalator'],
    ],
    outcome: 'not caught',
  },
  {
    category: 'Jobs',
    word: 'barista',
    larper: 4,
    rounds: [
      ['Tips', 'drinks', 'talking', 'uniform'],
      ['cappucino', 'apron', 'grind stuff', 'customers'],
    ],
    outcome: 'caught',
    guess: 'barista',
  },
  {
    category: 'Transportation',
    word: 'tow truck',
    larper: 1,
    rounds: [
      ['Loud', 'hook', 'breakdown'],
      ['Road', 'impound', 'moves stuff'],
    ],
    outcome: 'caught',
    guess: 'tow truck'
  },
  {
    category: 'Music & Entertainment',
    word: 'accordion',
    larper: 2,
    rounds: [
      ['polka', 'Concert', 'weird al', 'Squeeze'],
      ['french', 'Classical', 'norteño', 'My grandpa'],
    ],
    outcome: 'caught',
    guess: 'tuba',
  },
  {
    category: 'Video Games',
    word: 'Frogger',
    larper: 3,
    rounds: [
      ['Arcade', 'traffic', 'retro', 'Logs'],
      ['Seinfeld', 'splat', '8-bit', 'Crossing'],
    ],
    outcome: 'not caught',
  },
  {
    category: 'Fantasy & Fiction',
    word: 'yeti',
    larper: 5,
    rounds: [
      ['mountains', 'Abominable', 'Footprints', 'monsters inc', 'Scary'],
      ['furry', 'Himalayas', 'Blurry photo', 'cold', 'Snow'],
    ],
    outcome: 'caught',
    guess: 'yeti'
  },
  {
    category: 'Household Items',
    word: 'thermos',
    larper: 1,
    rounds: [
      ['kitchen', 'Soup', 'lunchbox', 'hot'],
      ['plastic', 'Camping', 'stanley', 'easy transportation'],
    ],
    outcome: 'caught',
    guess: 'water bottle',
  },
  {
    category: 'Events & Holidays',
    word: 'Super Bowl',
    larper: 2,
    rounds: [
      ['commercials', 'Fireworks', 'big show', 'with family/friends', 'february'],
      ['America', 'Party', 'competition', 'Betting', 'physical'],
    ],
    outcome: 'caught',
    guess: 'Super Bowl',
  },
  {
    category: 'Clothing & Accessories',
    word: 'Breastplate',
    larper: 3,
    rounds: [
      ['has metal', 'sturdy', 'wrist', 'heavy'],
      ['very old fashion', 'rare', 'rolex', 'army']
    ],
    outcome: 'caught',
    guess: 'watch'
  },
  {
    category: 'Food',
    word: 'Chicken tenders',
    larper: 2,
    rounds: [
      ['easy to eat', 'cooked', 'fingers'],
      ['fried', 'sauce', 'seasoning']
    ],
    outcome: 'caught',
    guess: 'fries'
  },
  {
    category: 'Places',
    word: 'temple',
    larper: 4,
    rounds: [
      ['Nature', "statues", "peaceful", "Old"],
      ['Pray', 'many kinds', "spiritual", "Asian"]
    ],
    outcome: 'not caught'
  },
  {
    category: 'Technology',
    word: 'Crypto',
    larper: 2,
    rounds: [
      ['Virtual', 'secure', 'expensive'],
      ['coins', 'hash', 'recent development']
    ],
    outcome: 'not caught'
  },
  {
    category: 'Fictional Characters',
    word: 'Goku',
    larper: 3,
    rounds: [
      ['anime', 'AAAAAAAAGH', 'powerful', 'transformation'],
      ['powerscalers', 'alien', 'super popular', '9000']
    ],
    outcome: 'caught',
    guess: 'Goku'
  },
  {
    category: 'Sports & Games',
    word: 'Checkers',
    larper: 1,
    rounds: [
      ['2 sides', 'simple', 'board', 'staple'],
      ['probably very old', 'black and white', 'sitting', 'pieces']
    ],
    outcome: 'not caught',
  },
  {
    category: 'Animals',
    word: 'worm',
    larper: 3,
    rounds: [
      ['Icky', 'round', 'small', 'Long'],
      ['Decompose', 'burrows', 'seen in my garden', 'has no eyes?']
    ],
    outcome: 'not caught'
  },
  {
    category: 'Household Items',
    word: 'pencil',
    larper: 2,
    rounds: [
      ['Homework', 'paper', 'write'],
      ['Color', 'convenient', 'lead']
    ],
    outcome: 'not caught'
  },
  {
    category: 'Video Games',
    word: 'Fire Emblem',
    larper: 3,
    rounds: [
      ['in Smash Bros', 'combat', 'many games', 'strategy'],
      ['swords', 'bows', 'Units', 'story-based']
    ],
    outcome: 'not caught'
  }
];
