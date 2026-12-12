/* OG Box shared core: menu and the Firebase realtime layer. Identical in storefront and admin console. */
(() => {
  'use strict';

  const UPI = { phone: '9003061876' };

  /* ---------- Menu (source: OG_BOX_Menu_A4_Final_Packaging_Charges_Inside_Pages_Only.pdf, 203 items across 22 categories) ---------- */
  // diet: v = veg, e = egg, n = non-veg. A fourth value pins the id of a product that already existed, so its price history and old orders carry over.
  const RAW_MENU = [
    ['Tea & Coffee', '☕', 28, 'Brewed fresh, traditional & classic', [
      ['Black Tea', 20, 'v'], ['Black Coffee', 20, 'v'], ['Lemon Tea', 25, 'v'], ['Honey Lemon Tea', 30, 'v'],
      ['Black Coffee with Karupatti', 30, 'v'], ['Black Coffee with Naatusakkarai', 25, 'v'],
      ['Black Tea with Karupatti', 30, 'v'], ['Black Tea with Naatusakkarai', 25, 'v'],
      ['Pineapple Lemon Tea', 30, 'v'], ['Sukku Malli Coffee', 25, 'v'], ['OG Tea', 25, 'v', 'tea'],
      ["90's Tea", 30, 'v'], ['OG Karupatti Coffee', 30, 'v'], ['Tea Without Sugar', 25, 'v'],
      ['Coffee Without Sugar', 30, 'v'], ['Boost', 30, 'v'], ['Horlicks', 30, 'v'],
      ['OG Tea with Karupatti', 30, 'v'], ['OG Tea with Naattuchakkarai', 30, 'v'],
      ['Milk', 25, 'v'], ['Biscuits', 5, 'v'], ['Panankarkandu Paal', 30, 'v']]],
    ['Fries & Nuggets', '🍟', 12, 'Golden, crunchy, shareable', [
      ['French Fries (150 gm)', 80, 'v'], ['Peri Peri French Fries (150 gm)', 90, 'v'],
      ['Masala French Fries (150 gm)', 100, 'v'], ['Smiley (6 pcs)', 70, 'v'],
      ['Veg Nuggets (8 pcs)', 90, 'v'], ['Cheese Corn Nuggets (7 pcs)', 90, 'v'],
      ['Chicken Nuggets (8 pcs)', 110, 'n'], ['Chicken Fingers (7 pcs)', 120, 'n'],
      ['Chicken Popcorn (120 gm)', 140, 'n'], ['Loaded Fries', 300, 'v'],
      ['Nashville Loaded Fries', 350, 'n'], ['Korean Loaded Fries', 360, 'n']]],
    ['Sandwiches', '🥪', 38, 'Toasted, stuffed, never boring', [
      ['Veg Sandwich', 110, 'v'], ['Egg Sandwich', 120, 'e'], ['Veg Cheese Sandwich', 130, 'v'],
      ['Mushroom Sandwich', 140, 'v'], ['Paneer Sandwich', 150, 'v'], ['Chicken Sandwich', 160, 'n'],
      ['Chicken Cheese Sandwich', 170, 'n'], ['Special Club Chicken Sandwich', 250, 'n']]],
    ['Rolls', '🌯', 5, 'Rolled, wrapped, packed with flavour', [
      ['Veg Roll', 90, 'v'], ['Paneer Roll', 120, 'v'], ['Crispy Chicken Roll', 130, 'n'],
      ['Chicken Cheese Roll', 140, 'n'], ['Peri Peri Chicken Roll', 140, 'n'], ['BBQ Chicken Roll', 180, 'n']]],
    ['Burgers', '🍔', 20, 'Stacked, saucy, unforgettable', [
      ['Veg Burger', 120, 'v'], ['Paneer Burger', 140, 'v'], ['Chicken Burger', 160, 'n'],
      ['Crispy Paneer Burger', 200, 'v'], ['Crispy Chicken Burger', 220, 'n'],
      ['Crispy Chicken Cheese Burger', 240, 'n'], ['Double Crispy Chicken Burger', 300, 'n'],
      ['Double Crispy Chicken Cheese Burger', 350, 'n'], ['Special Triple Tower Burger', 400, 'n'],
      ['Nashville Fried Chicken Burger', 280, 'n'], ['Korean Fried Chicken Burger', 300, 'n']]],
    ['Bread Omelette', '🍳', 45, 'Fluffy, hot, made to order', [
      ['Bread Omelette', 70, 'e'], ['Cheese Bread Omelette', 90, 'e'], ['Paneer Bread Omelette', 100, 'e'],
      ['Chicken Bread Omelette', 110, 'n'], ['Chicken Cheese Bread Omelette', 120, 'n'],
      ['Special Chicken Cheese Bread Omelette', 160, 'n']]],
    ['Maggi', '🍜', 48, 'Comfort in a bowl', [
      ['Maggi', 70, 'v'], ['Peri Peri Maggi', 80, 'v'], ['Egg Maggi', 90, 'e'],
      ['Cheese Maggi', 90, 'v'], ['Chicken Maggi', 110, 'n'], ['Chicken Cheese Maggi', 130, 'n'],
      ['Special BBQ Cheese Maggi', 180, 'n']]],
    ['Fresh Juice', '🍹', 150, 'Freshly pressed, cool and fruity', [
      ['Sapota Juice', 90, 'v'], ['Fig Juice', 90, 'v'], ['Muskmelon Juice', 80, 'v'],
      ['Pineapple Juice', 80, 'v'], ['Watermelon Juice', 80, 'v'], ['Apple Juice', 110, 'v'],
      ['Mosambi Juice', 100, 'v'], ['Pomegranate Juice', 120, 'v'], ['Orange Juice', 120, 'v'],
      ['Red Banana Juice', 130, 'v'], ['Avocado Juice', 150, 'v'], ['Dragon Fruit Juice', 160, 'v'],
      ['Papaya Juice', 70, 'v']]],
    ['Lime & Fruit Coolers', '🍋', 95, 'Zesty, chilled coolers', [
      ['Strawberry Lime', 100, 'v'], ['Carrot Lime', 70, 'v'], ['Grape Lime', 80, 'v'],
      ['Lime Sweet', 50, 'v'], ['Lime Salt', 50, 'v'], ['Pineapple Lime', 90, 'v'],
      ['Mint Lime', 90, 'v'], ['Ginger Lime', 70, 'v'], ['Musk Lime', 90, 'v'], ['Beetroot Lime', 70, 'v']]],
    ['Mojitos', '🍹', 170, 'Crisp, fizzy and refreshing', [
      ['Blue Curacao', 90, 'v'], ['Mangusthan', 80, 'v'], ['Mint & Lime Mojito', 90, 'v'],
      ['Spicy Pink Guava', 110, 'v'], ['Original Mojito', 120, 'v'], ['Orange Mojito', 110, 'v']]],
    ['Healthy Juice', '🥬', 125, 'Clean, green & wholesome', [
      ['Amla', 60, 'v'], ['Cucumber', 60, 'v'], ['Beetroot', 70, 'v'],
      ['Cucumber Pepper Lime', 80, 'v'], ['Carrot Beetroot', 100, 'v'],
      ['Carrot Beetroot Cucumber', 110, 'v'], ['ABC', 120, 'v']]],
    ['Lime Soda', '🫧', 195, 'Sparkling, tangy & spiced', [
      ['Lemon Soda', 60, 'v'], ['Pepper Soda', 70, 'v'], ['Chilli Soda', 80, 'v'],
      ['Jaljeera Soda', 90, 'v'], ['Orange Chilli Soda', 100, 'v'], ['Grape Chilli Soda', 100, 'v'],
      ['Pine Chilli Soda', 100, 'v'], ['Grape Pepper Soda', 100, 'v']]],
    ['Fruits with Ice Cream Milkshakes', '🍨', 310, 'Real fruit blended with ice cream', [
      ['Apple Milkshake', 90, 'v'], ['Sapota Milkshake', 130, 'v'], ['Banana Milkshake', 130, 'v'],
      ['Strawberry Milkshake', 150, 'v'], ['Mango Milkshake', 120, 'v'], ['Dates Milkshake', 140, 'v'],
      ['Kiwi Milkshake', 160, 'v'], ['Pomegranate Milkshake', 150, 'v'], ['Dragon Fruit Milkshake', 180, 'v'],
      ['Red Banana Milkshake', 160, 'v'], ['Avocado Milkshake', 180, 'v']]],
    ['Lassi', '🥛', 285, 'Thick, chilled & creamy', [
      ['Sweet Lassi', 80, 'v'], ['Papaya Lassi', 50, 'v'], ['Pista Lassi', 90, 'v'],
      ['Strawberry Lassi', 110, 'v'], ['Grape Lassi', 110, 'v'], ['Mango Lassi', 90, 'v'],
      ['Pineapple Lassi', 110, 'v'], ['Banana Lassi', 120, 'v'], ['Sapota Lassi', 120, 'v']]],
    ['Falooda', '🍧', 330, 'Layered, rich & indulgent', [
      ['Vanilla Falooda', 220, 'v'], ['Strawberry Falooda', 220, 'v'], ['Chocolate Falooda', 220, 'v'],
      ['Butterscotch Falooda', 220, 'v'], ['Pista Falooda', 220, 'v'], ['Blackcurrant Falooda', 220, 'v'],
      ['Royal Falooda', 300, 'v'], ['Titan Falooda', 400, 'v']]],
    ['Ice Cream & Other Milkshakes', '🥤', 320, 'Thick, creamy, indulgent', [
      ['Vanilla Milkshake', 190, 'v'], ['Chocolate Milkshake', 190, 'v'], ['Butterscotch Milkshake', 190, 'v'],
      ['Pista Milkshake', 150, 'v'], ['Black Currant Milkshake', 190, 'v'], ['Coffee Milkshake', 150, 'v'],
      ['Blueberry Milkshake', 150, 'v'], ['Kulfi Milkshake', 150, 'v'], ['Oreo Milkshake', 120, 'v'],
      ['Dairy Milkshake', 140, 'v'], ['KitKat Milkshake', 150, 'v'], ['Dark Fantasy Milkshake', 200, 'v'],
      ['OG Special Sharjah', 250, 'v'], ['OG Special Dubai Milkshake', 300, 'v'], ['OG Special Milkshake', 380, 'v']]],
    ['Smoothies', '🍓', 340, 'Velvety fruit & chocolate blends', [
      ['Papaya Smoothie', 240, 'v'], ['Blueberry Smoothie', 280, 'v'], ['Mix Berry Smoothie', 350, 'v'],
      ['Strawberry Smoothie', 230, 'v'], ['Chocolate Smoothie', 230, 'v'], ['Mango Smoothie', 180, 'v'],
      ['Avocado Smoothie', 280, 'v'], ['Banana Smoothie', 250, 'v'], ['Grape Smoothie', 240, 'v'],
      ['Apple Smoothie', 240, 'v'], ['OG Special Ben10 Smoothie', 300, 'v']]],
    ['Tender Milk', '🥥', 180, 'Cool tender coconut milk blends', [
      ['Tender Milk', 100, 'v'], ['Tender Athi Milk', 140, 'v'], ['Tender Sapota Milk', 130, 'v'],
      ['Tender Oreo Milk', 130, 'v'], ['Tender Avocado Milk', 170, 'v'], ['Tender Strawberry Milk', 180, 'v']]],
    ['Madurai OG', '🏮', 35, 'Traditional Madurai favourites', [
      ['Paruthi Paal', 40, 'v'], ['Verkadalai', 20, 'v'], ['Sundal', 20, 'v'],
      ['Paal Kolukattai', 40, 'v'], ['Paniyaram Sweet (5 pcs)', 40, 'v'],
      ['Paniyaram Spicy (5 pcs)', 40, 'v'], ['Badam Paal', 40, 'v']]],
    ["OG Chef's Special", '🔥', 8, 'Signature dish from our kitchen', [
      ['Special Peri Peri Crispy Mushroom', 220, 'v']]],
    ['Tea, Coffee & Other Parcels', '📦', 25, 'Packed hot & fresh to go', [
      ['OG Tea Parcel - Silver Cover (3 servings)', 75, 'v'], ['OG Tea Parcel - Silver Cover (4 servings)', 100, 'v'],
      ['OG Karupatti Coffee Parcel - Silver Cover (3 servings)', 90, 'v'], ['OG Karupatti Coffee Parcel - Silver Cover (4 servings)', 120, 'v'],
      ['OG Tea Parcel - Thermal Pack (3 servings)', 120, 'v'], ['OG Tea Parcel - Thermal Pack (4 servings)', 140, 'v'],
      ['OG Karupatti Coffee Parcel - Thermal Pack (3 servings)', 130, 'v'], ['OG Karupatti Coffee Parcel - Thermal Pack (4 servings)', 160, 'v'],
      ['Badam Paal Parcel', 50, 'v'], ['Paruthi Paal Parcel', 50, 'v'], ['Sundal Parcel', 25, 'v'],
      ['Paniyaram Spicy Parcel', 45, 'v'], ['Paniyaram Sweet Parcel', 45, 'v']]],
    ['Extras', '🧀', 40, 'Add a little extra', [
      ['Extra Cheese', 30, 'v'], ['Extra Mayo', 20, 'v'], ['Extra Veggies', 40, 'v'],
      ['Extra Chicken', 50, 'n'], ['Extra Toppings', 20, 'v'], ['Extra Nuts and Dates', 40, 'v']]]
  ];

  /* Previous built-in 50-item menu, retired so old orders still read and price correctly. */
  const PREV_MENU = [
    ['Brewed With Care', '☕', 28, 'Tea and coffee, brewed fresh', [
      ['Chai', 25, 'v', 'tea'], ['Ginger Tea', 30, 'v'], ['Lemon Tea', 25, 'v'], ['Black Coffee', 25, 'v'], ['Filter Coffee', 35, 'v']]],
    ['Refreshers', '🍹', 150, 'Cool, fresh and fruity', [
      ['Lemon', 59, 'v'], ['Grape', 69, 'v'], ['Guava', 69, 'v'], ['Virgin Mojito', 79, 'v']]],
    ['Milkshake', '🥛', 320, 'Thick, creamy, indulgent', [
      ['Mango', 159, 'v'], ['Tender Coconut', 149, 'v'], ['Avocado', 169, 'v'], ['Chocolate Shake', 169, 'v']]],
    ['Crispy Bites', '🍟', 12, 'Golden, crunchy, shareable', [
      ['French Fries', 99, 'v'], ['Peri Peri Fries', 109, 'v'], ['Chicken Popcorn', 119, 'n'], ['Paneer Popcorn', 119, 'v']]],
    ['OG Box Special', '🍫', 25, 'Our most-loved sips', [
      ['Hot Chocolate', 169, 'v'], ['Protein Shake (No Sugar)', 169, 'v', 'protein-shake'], ['Cold Coffee', 159, 'v']]],
    ['Salads', '🥗', 120, 'Fresh, crisp and protein-rich', [
      ['Chicken Salad', 249, 'n'], ['Veg Protein Salad', 249, 'v']]],
    ['Burger', '🍔', 20, 'Stacked, saucy, unforgettable', [
      ['Paneer Royale Burger', 199, 'v'], ['Mystic Mushroom Burger', 199, 'v'], ['Hot & Crispy Burger', 239, 'n'],
      ['The Aurora Mint Burger (Chicken)', 249, 'n', 'the-aurora-mint-burger'], ['The Aurora Mint Burger (Beef)', 279, 'n', 'thr-aurora-mint-beef-burger'],
      ['The Apollo Tikka Burger (Chicken)', 259, 'n', 'the-apollo-tikka-burger-ufo'], ['The Apollo Tikka Burger (Beef)', 289, 'n', 'the-apollo-tikka-beef-burger'],
      ['The Artemis Tikka Burger (Chicken)', 249, 'n', 'the-artemis-tikka-burger-ufo'], ['The Artemis Tikka Burger (Beef)', 279, 'n', 'the-artemis-malai-beef-burger']]],
    ['Wraps', '🌯', 5, 'Rolled, wrapped, out of this world', [
      ['Paneer Peri Wrap', 169, 'v'], ['Mushroom Medley Wrap', 169, 'v'], ['Crispy Chicken Wrap', 179, 'n'],
      ['Mint Magic Wrap (Chicken)', 189, 'n', 'mint-magic-wrap'], ['Mint Magic Wrap (Beef)', 210, 'n', 'mint-magic-beef-wrap'],
      ['Tandoori Tikka Wrap (Chicken)', 189, 'n', 'tandoori-tikka-wrap'], ['Tandoori Tikka Wrap (Beef)', 210, 'n', 'tandoori-beef-wrap'],
      ['Malai Tikka Wrap (Chicken)', 189, 'n', 'malai-tikka-wrap'], ['Malai Tikka Wrap (Beef)', 210, 'n', 'malai-beef-wrap']]],
    ['Momos', '🥟', 350, 'Steamed pockets of joy', [
      ['Veg Momos', 89, 'v'], ['Chicken Momos', 99, 'n'], ['Beef Momos', 119, 'n']]],
    ['Loaded Fries', '🧀', 45, 'Piled high, smothered in cheese', [
      ['Chicken Loaded Fries', 199, 'n'], ['Beef Loaded Fries', 229, 'n']]],
    ['Signature Dish', '🔥', 8, 'From our kitchen', [
      ['Dragon Fire Chicken', 279, 'n'], ['Dragon Fire Paneer', 269, 'v'], ['Cheesy Chicken', 259, 'n'],
      ['Kiddo Burger (Chicken, 8 pc)', 289, 'n'], ['Kiddo Burger (Beef, 6 pc)', 289, 'n']]]
  ];

  /* The previous built-in menu (85 items). Products it no longer sells stay known (retired) so old orders still read and price correctly,
     and the prices of products that were kept seed their price history when an older config/menu is migrated. */
  const LEGACY_MENU = [
    ['Tea & Coffee', '☕', 28, 'Hot classics, brewed fresh', [
      ['Masala Tea', 25, 'v'], ['Lemon Tea', 25, 'v'], ['Black Brew', 25, 'v'], ['Ginger Tea', 30, 'v'], ['Filter Coffee', 30, 'v']]],
    ['Sandwiches', '🥪', 38, 'Toasted, stuffed, never boring', [
      ['Veg Sandwich', 59, 'v'], ['Paneer Sandwich', 69, 'v'], ['Mushroom Sandwich', 69, 'v'], ['Chicken Sandwich', 79, 'n'], ['Schezwan Chicken Sandwich', 89, 'n']]],
    ['Maggie', '🍜', 48, 'Comfort in a bowl', [
      ['Plain Maggie', 49, 'v'], ['Veg Maggie', 59, 'v'], ['Cheese Maggie', 59, 'v'], ['Egg Maggie', 69, 'e'], ['Chicken Maggie', 79, 'n']]],
    ['Omelettes', '🍳', 45, 'Fluffy, hot, made to order', [
      ['Plain Omelette', 30, 'e'], ['Cheese Omelette', 49, 'e'], ['Chicken Omelette', 59, 'n']]],
    ["Momo's", '🥟', 350, 'Steamed pockets of joy', [
      ["Veg Momos", 69, 'v'], ["Schezwan Veg Momos", 79, 'v'], ["Chicken Momos", 89, 'n'], ["Schezwan Chicken Momos", 99, 'n']]],
    ['Kids Snacks', '🍟', 12, 'Little bites, big smiles', [
      ['Paneer Pops', 99, 'v'], ['Chicken Pops', 99, 'n'], ['French Fries', 99, 'v'], ['Peri Peri Fries', 99, 'v'], ['Patty Veg Burger', 129, 'v'],
      ['Chicken Burger', 139, 'n'], ['Kiddo Veg Burger', 89, 'v'], ['Kiddo Chicken Burger', 99, 'n'], ['Chicken Loaded Fries', 189, 'n'], ['Paneer Loaded Fries', 159, 'v']]],
    ['Water Based Drinks (400ml)', '🍉', 150, 'Cool, fresh and fruity', [
      ['Watermelon', 49, 'v'], ['Musk Melon', 49, 'v'], ['Lemon Juice', 29, 'v'], ['Mint Lime', 29, 'v'], ['Guava', 69, 'v'], ['Sapodilla (Sapota)', 69, 'v'], ['Grape', 69, 'v']]],
    ['Milk Based Drinks (300ml)', '🥛', 320, 'Thick, creamy, indulgent shakes', [
      ['Tender Coconut', 149, 'v'], ['Avocado', 149, 'v'], ['Jackfruit', 149, 'v'], ['Strawberry', 149, 'v'], ['Custard Apple', 149, 'v'], ['Mango', 149, 'v'], ['Dry Fig', 149, 'v']]],
    ["OG Box Specials", '🍗', 18, 'Signature plates from our kitchen', [
      ['Cheesy Chicken', 249, 'n'], ['Dragon Fire Chicken', 249, 'n'], ['Chicken Protein Salad', 229, 'n'], ['Veg Protein Salad', 189, 'v']]],
    ['OG Box Special Drinks', '🍫', 25, 'Our most-loved sips', [
      ['Mocha Mist', 159, 'v'], ['Magic Milo', 149, 'v'], ['Hot Chocolate', 169, 'v'], ['OG Box Fuel', 159, 'v'], ['Chocolate Shake', 159, 'v']]],
    ["Chicken Tikka's", '🍢', 8, 'Char-grilled, juicy, smoky', [
      ['Mint Fusion Tikka', 279, 'n'], ['Malai Mist Tikka', 279, 'n'], ['Tandoori Blaze Tikka', 279, 'n']]],
    ['Veg Tikkas', '🧆', 140, 'Tandoor-kissed vegetarian stars', [
      ['Herb Paneer Tikka', 229, 'v'], ['Forest Mushroom Tikka', 219, 'v']]],
    ['Non-Veg Burgers', '🍔', 20, 'Stacked, saucy, unforgettable', [
      ['The Artemis Tikka Burger (UFO)', 239, 'n'], ['The Aurora Mint Burger', 249, 'n'], ['Hot & Crispy Burger', 229, 'n'], ['The Apollo Tikka Burger (UFO)', 249, 'n']]],
    ['Veg Burgers', '🥬', 100, 'Crunchy, melty and meat-free', [
      ['Mystic Mushroom Burger', 189, 'v'], ['Paneer Royale Burger', 199, 'v']]],
    ['Cosmic Wraps (Non-Veg)', '🌯', 5, 'Rolled, wrapped, out of this world', [
      ['Crispy Chicken Wrap', 179, 'n'], ['Mint Magic Wrap', 189, 'n'], ['Malai Tikka Wrap', 189, 'n'], ['Tandoori Tikka Wrap', 189, 'n']]],
    ['Cosmic Wraps (Veg)', '🥙', 125, 'Fresh, hearty vegetarian wraps', [
      ['Mushroom Medley Wrap', 159, 'v'], ['Paneer Peri Wrap', 169, 'v']]],
    ['Combo Boxes & Combos', '🍱', 265, 'More food, better value', [
      ['Tea/Coffee/Cookies + French Fries', 69, 'v'], ["Tea/Coffee/Cookies + Veg Momos", 99, 'v'], ["Tea/Coffee/Cookies + Chicken Momos", 119, 'n'],
      ['Tea/Coffee/Cookies + Veg Sandwich', 99, 'v'], ['Tea/Coffee/Cookies + Chicken Sandwich', 119, 'n'],
      ['Veg Burger/Wrap + Paneer Pops + Fries + Coke', 219, 'v'], ['Non Veg Burger/Wrap + Popcorn + Fries + Coke', 259, 'n'],
      ['Paneer Loaded Fries + Mojito', 219, 'v'], ['Chicken Loaded Fries + Mojito', 249, 'n']]],
    ['Tikka & Protein Combos', '💪', 175, 'Protein-packed power meals', [
      ['Tikka + 2 Roti + Grape Splash', 329, 'n'], ['Veg Tikka + 2 Roti + Grape Splash', 299, 'v'],
      ['Non Veg Salad + Red Banana Shake', 329, 'n'], ['Veg Salad + Red Banana Shake', 299, 'v']]]
  ];

  const BESTSELLERS = new Set(['special-peri-peri-crispy-mushroom', 'og-special-milkshake', 'tea', 'loaded-fries', 'special-triple-tower-burger', 'royal-falooda']);
  const ICON_RULES = [
    [/coffee|mocha|brew/i, '☕'], [/tea|chai/i, '🍵'], [/mojito/i, '🍹'], [/falooda/i, '🍧'], [/lassi/i, '🥛'], [/smoothie/i, '🥤'],
    [/soda/i, '🫧'], [/dragon fire|crispy mushroom/i, '🔥'], [/cheesy|cheese/i, '🧀'], [/popcorn/i, '🍿'], [/sandwich/i, '🥪'],
    [/magg/i, '🍜'], [/omelette/i, '🍳'], [/momo/i, '🥟'], [/burger/i, '🍔'], [/wrap|roll/i, '🌯'], [/loaded|fries|smiley|nuggets/i, '🍟'],
    [/watermelon/i, '🍉'], [/musk/i, '🍈'], [/lemon|lime/i, '🍋'], [/guava/i, '🍐'], [/sapodilla|sapota/i, '🥔'], [/grape/i, '🍇'],
    [/tender|coconut/i, '🥥'], [/avocado/i, '🥑'], [/strawberry/i, '🍓'], [/apple/i, '🍎'], [/mango/i, '🥭'], [/fig|berry/i, '🫐'],
    [/chocolate|milo|oreo|kitkat|dark fantasy/i, '🍫'], [/milkshake|shake|milk|paal/i, '🥤'], [/salad/i, '🥗'],
    [/tikka|chicken|pops|fingers/i, '🍗'], [/paneer|mushroom/i, '🧀'], [/parcel/i, '📦']
  ];
  const slug = (s) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const iconFor = (name, fallback) => {
    const hit = ICON_RULES.find(([re]) => re.test(name));
    return hit ? hit[1] : fallback;
  };

  const BASE = RAW_MENU.map(([name, icon, hue, tagline, items]) => {
    const cat = { id: slug(name), name, icon, hue, tagline, items: [] };
    items.forEach(([iname, price, diet, pinned]) => {
      const id = pinned || slug(iname);
      cat.items.push({ id, name: iname, price, diet, cat: cat.id, icon: iconFor(iname, icon), best: BESTSELLERS.has(id) });
    });
    return cat;
  });
  {
    const seen = new Set();
    BASE.forEach((c) => c.items.forEach((i) => { if (seen.has(i.id)) throw new Error(`Duplicate menu id ${i.id}`); seen.add(i.id); }));
  }
  const BASE_ITEMS = new Map(BASE.flatMap((c) => c.items).map((i) => [i.id, i]));

  // Every product the cafe has ever sold from the built-in menus (plus two created in the live editor), with the price it last had there.
  const LEGACY = new Map([...LEGACY_MENU, ...PREV_MENU].flatMap(([, icon, , , items]) => items.map(([name, price, diet, pinned]) => {
    const id = pinned || slug(name);
    return [id, { id, name, price, diet, icon: iconFor(name, icon) }];
  })));
  [['chocolate-shake-2', 'Chocolate Shake', 169], ['test', 'Test', 1]].forEach(([id, name, price]) => LEGACY.set(id, { id, name, price, diet: 'v', icon: iconFor(name, '🍽️') }));
  const RETIRED = new Map([...LEGACY].filter(([id]) => !BASE_ITEMS.has(id)));
  // config/menu docs written before this version carry the old layout; they are reset to the built-in menu and only their price history is kept.
  const MENU_V = 3;
  // Just after the owner's last edit of the old layout, so older orders keep the price they were placed at.
  const MENU_EPOCH = 1795560000000;

  /* The owner's changes live in config/menu: price history (px: id -> ["ts:price", ...]), hidden items (hid), extra categories (cats)
     extra products (items) and deleted items (del). Built-in products and sections are edited through overrides (ov, cov); deleted sections
     are tombstones (dcat, so they can be restored) and ord is the section order. ITEMS holds every item (hidden and deleted ones too, so old
     orders still read), MENU only what customers can order. All are rebuilt in place, so anything holding a reference to them sees the change. */
  const ITEMS = new Map();
  const MENU = [];
  const HIDDEN = [];
  const GONE_CATS = [];
  const MENU_MAX = { items: 300, cats: 36, catDocs: 60, hist: 12, price: 9999 };
  const DIET_IDS = ['v', 'e', 'n'];
  let menuDoc = { v: MENU_V, ts: 0, px: {}, hid: [], del: [], cats: [], items: [], ov: {}, cov: {}, dcat: [], ord: [] };
  const menuId = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(s);
  const okPrice = (p) => Number.isInteger(p) && p >= 1 && p <= MENU_MAX.price;

  function cleanMenu(d) {
    const o = { v: MENU_V, ts: Number(d && d.ts) || 0, px: {}, hid: [], del: [], cats: [], items: [], ov: {}, cov: {}, dcat: [], ord: [] };
    if (!d || typeof d !== 'object') return o;
    const legacy = d.v !== MENU_V;
    if (legacy) d = { ts: d.ts, px: d.px };
    const catIds = new Set(BASE.map((c) => c.id));
    const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    (Array.isArray(d.cats) ? d.cats : []).slice(0, MENU_MAX.catDocs).forEach((c) => {
      const name = c && clean(c.name, 40);
      if (!name || !menuId(c.id) || catIds.has(c.id)) return;
      catIds.add(c.id);
      o.cats.push({ id: c.id, name, icon: cleanIcon(c.icon) || '🍽️', hue: (((Math.floor(Number(c.hue)) || 0) % 360) + 360) % 360, tagline: clean(c.tagline, 60) });
    });
    const itemIds = new Set([...BASE_ITEMS.keys(), ...RETIRED.keys()]);
    const px = {};
    Object.keys(d.px && typeof d.px === 'object' ? d.px : {}).slice(0, 500).forEach((id) => {
      const h = (Array.isArray(d.px[id]) ? d.px[id] : []).map((s) => { const [t, p] = String(s).split(':').map(Number); return [t, p]; })
        .filter(([t, p]) => Number.isFinite(t) && t >= 0 && okPrice(p)).sort((a, b) => a[0] - b[0]).slice(-MENU_MAX.hist);
      if (h.length) px[id] = h;
    });
    if (legacy) {
      BASE_ITEMS.forEach((it, id) => {
        const old = LEGACY.get(id);
        const h = px[id] || (old ? [[0, old.price]] : []);
        if (!h.length || h[h.length - 1][1] === it.price) return;
        h.push([MENU_EPOCH, it.price]);
        px[id] = h.slice(-MENU_MAX.hist);
      });
    }
    (Array.isArray(d.items) ? d.items : []).slice(0, MENU_MAX.items).forEach((i) => {
      const name = i && clean(i.name, 50);
      if (!name || !menuId(i.id) || itemIds.has(i.id) || !catIds.has(i.cat) || !px[i.id]) return;
      itemIds.add(i.id);
      const it = { id: i.id, name, cat: i.cat, diet: DIET_IDS.includes(i.diet) ? i.diet : 'v', icon: cleanIcon(i.icon) };
      const desc = clean(i.desc, 90);
      if (desc) it.desc = desc;
      if (i.best === true) it.best = true;
      o.items.push(it);
    });
    Object.keys(px).forEach((id) => { if (itemIds.has(id)) o.px[id] = px[id]; });
    o.hid = [...new Set(Array.isArray(d.hid) ? d.hid : [])].filter((id) => itemIds.has(id));
    o.del = [...new Set(Array.isArray(d.del) ? d.del : [])].filter((id) => itemIds.has(id));
    Object.keys(plain(d.ov)).filter((id) => BASE_ITEMS.has(id)).forEach((id) => {
      const v = plain(d.ov[id]);
      const e = {};
      const name = clean(v.name, 50);
      if (name) e.name = name;
      const desc = clean(v.desc, 90);
      if (desc) e.desc = desc;
      if (DIET_IDS.includes(v.diet)) e.diet = v.diet;
      const icon = cleanIcon(v.icon);
      if (icon) e.icon = icon;
      if (catIds.has(v.cat)) e.cat = v.cat;
      if (typeof v.best === 'boolean') e.best = v.best;
      if (Object.keys(e).length) o.ov[id] = e;
    });
    Object.keys(plain(d.cov)).filter((id) => BASE.some((c) => c.id === id)).forEach((id) => {
      const v = plain(d.cov[id]);
      const e = {};
      const name = clean(v.name, 40);
      if (name) e.name = name;
      const icon = cleanIcon(v.icon);
      if (icon) e.icon = icon;
      if (typeof v.tagline === 'string') e.tagline = clean(v.tagline, 60);
      if (Object.keys(e).length) o.cov[id] = e;
    });
    const ids = (v) => [...new Set(Array.isArray(v) ? v : [])].filter((id) => catIds.has(id));
    o.dcat = ids(d.dcat);
    o.ord = ids(d.ord);
    return o;
  }

  function applyMenu(d) {
    menuDoc = cleanMenu(d);
    const hid = new Set(menuDoc.hid);
    const del = new Set(menuDoc.del);
    const dcat = new Set(menuDoc.dcat);
    ITEMS.clear(); MENU.length = 0; HIDDEN.length = 0; GONE_CATS.length = 0;
    const cats = [...BASE.map((c) => ({ ...c, ...menuDoc.cov[c.id], items: [] })), ...menuDoc.cats.map((c) => ({ ...c, custom: true, items: [] }))];
    const byCat = new Map(cats.map((c) => [c.id, c]));
    const put = (it) => {
      const item = { ...it, gone: del.has(it.id) || dcat.has(it.cat) };
      item.hide = hid.has(it.id) || item.gone;
      const h = menuDoc.px[it.id];
      if (h) item.price = h[h.length - 1][1];
      ITEMS.set(item.id, item);
      byCat.get(item.cat).all.push(item);
      if (item.gone) return;
      (item.hide ? HIDDEN : byCat.get(item.cat).items).push(item);
    };
    cats.forEach((c) => { c.all = []; });
    BASE.forEach((c) => c.items.forEach((i) => put({ ...i, ...menuDoc.ov[i.id] })));
    menuDoc.items.forEach((i) => put({ ...i, price: 0, best: i.best === true, custom: true, icon: i.icon || iconFor(i.name, byCat.get(i.cat).icon) }));
    RETIRED.forEach((it, id) => {
      const h = menuDoc.px[id];
      ITEMS.set(id, { ...it, cat: '', best: false, price: h ? h[h.length - 1][1] : it.price, gone: true, hide: true, retired: true });
    });
    const rank = new Map(menuDoc.ord.map((id, n) => [id, n]));
    const at = (c) => (rank.has(c.id) ? rank.get(c.id) : menuDoc.ord.length);
    cats.map((c, n) => [c, n]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).forEach(([c]) => (dcat.has(c.id) ? GONE_CATS : MENU).push(c));
  }
  applyMenu(null);

  // The price an item had when an order was placed, so changing a price never rewrites old orders.
  function priceAt(id, ts) {
    const it = ITEMS.get(id);
    if (!it) return 0;
    const h = menuDoc.px[id];
    if (!h) return it.price;
    let p = h[0][1];
    for (const [t, v] of h) if (t <= ts) p = v;
    return p;
  }
  const unit = (o, id) => priceAt(id, o && Number(o.ts) ? Number(o.ts) : now());

  /* ---------- Status model ---------- */
  const STATUS = {
    pending: { label: 'Received', short: 'New', color: '#f59e0b', step: 0 },
    accepted: { label: 'Accepted', short: 'Accepted', color: '#3b82f6', step: 1 },
    cooking: { label: 'Cooking', short: 'Cooking', color: '#f97316', step: 2 },
    ready: { label: 'Ready', short: 'Ready', color: '#10b981', step: 3 },
    out: { label: 'Out for delivery', short: 'On the way', color: '#8b5cf6', step: 4 },
    completed: { label: 'Completed', short: 'Done', color: '#22c55e', step: 5 },
    rejected: { label: 'Rejected', short: 'Rejected', color: '#ef4444', step: -1 }
  };
  const NEXT = { pending: ['accepted', 'rejected'], accepted: ['cooking', 'rejected'], cooking: ['ready'], ready: ['completed', 'out'], out: ['completed'], completed: [], rejected: [] };
  // 'Out for delivery' only exists for delivery orders, and a delivery can only be closed from 'out' (with the customer's code, or manually).
  const nextFor = (o, s) => {
    const del = !!(o && o.svc === 'deliver');
    return (NEXT[s] || []).filter((x) => (x === 'out' ? del : !(del && s === 'ready' && x === 'completed')));
  };
  const statusLabel = (o, s, r) => (s === 'rejected' && r === CANCEL.REASON ? 'Cancelled' : o && o.svc === 'deliver' && s === 'completed' ? 'Delivered' : (STATUS[s] || STATUS.pending).label);

  /* A customer may cancel their own order for 5 minutes after placing it, until the kitchen starts cooking. firestore.rules enforces the same window (plus 5 s of slack). */
  const CANCEL = { MS: 300000, REASON: 'Cancelled by customer', FROM: ['pending', 'accepted'] };
  const cancelLeft = (o) => Math.max(0, CANCEL.MS - (Date.now() - (Number(o && o.ts) || 0)));

  /* ---------- Delivery area: straight-line distance from the cafe ---------- */
  const SHOP = { lat: 12.890399143749113, lng: 80.17425983123947 };
  const DELIVERY_KM = 15; // farthest we deliver
  // Delivery fee by straight-line km: free up to FREE_KM, Rs 15/km from 5 to 10 km, Rs 20/km beyond 10 km.
  const FREE_KM = 5, MID_KM = 10, RATE_MID = 15, RATE_FAR = 20;
  const validPoint = (lat, lng) => typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && Number.isFinite(lat) && Number.isFinite(lng);
  const distKm = (a, b) => {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  const fromShopKm = (lat, lng) => distKm(SHOP, { lat, lng });
  const inRange = (lat, lng) => validPoint(lat, lng) && fromShopKm(lat, lng) <= DELIVERY_KM;
  const deliveryFee = (km) => {
    const k = Math.round(km * 10) / 10;
    return Math.round(RATE_MID * Math.max(0, Math.min(k, MID_KM) - FREE_KM) + RATE_FAR * Math.max(0, k - MID_KM));
  };
  // Rough ride time: roads are about 1.35x the straight line, at about 22 km/h through traffic.
  const etaMin = (km) => Math.max(1, Math.round((km * 1.35 / 22) * 60));
  // Home-delivery figures from [{ o, s }] rows (s = status). Rejected orders are not sales.
  const deliveryStats = (rows) => {
    const all = rows.filter((x) => x.o.svc === 'deliver');
    const ok = all.filter((x) => x.s !== 'rejected');
    const sum = (a, f) => a.reduce((t, x) => t + f(x.o), 0);
    const km = (x) => Math.round(fromShopKm(x.o.lat, x.o.lng) * 10) / 10;
    const band = (lo, hi) => { const b = ok.filter((x) => km(x) > lo && km(x) <= hi); return { n: b.length, fees: sum(b, (o) => o.fee || 0), sales: sum(b, (o) => o.total) }; };
    const sales = sum(ok, (o) => o.total), fees = sum(ok, (o) => o.fee || 0);
    return {
      placed: all.length, n: ok.length, rejected: all.length - ok.length,
      completed: ok.filter((x) => x.s === 'completed').length, active: ok.filter((x) => x.s !== 'completed'),
      sales, fees, food: sales - fees, avg: ok.length ? Math.round(sales / ok.length) : 0,
      avgKm: ok.length ? ok.reduce((t, x) => t + km(x), 0) / ok.length : 0,
      bands: { free: band(-1, FREE_KM), mid: band(FREE_KM, MID_KM), far: band(MID_KM, Infinity) },
      upi: ok.filter((x) => x.o.pay === 'upi').length, cod: ok.filter((x) => x.o.pay !== 'upi').length
    };
  };
  const r5 = (n) => Math.round(n * 1e5) / 1e5;

  /* ---------- Helpers ---------- */
  const fmt = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  // Menu icons are emoji: also drop characters that could break out of an HTML attribute, wherever the icon ends up.
  const cleanIcon = (v) => clean(v, 8).replace(/[&"'`=]/g, '');
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const randomString = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => ALPHABET[x % ALPHABET.length]).join('');
  // Order id is also the invoice number printed on the bill: OG Box orders are OG-XXXXXXXXXX.
  // LH- ids (orders placed before the OG Box rebrand) stay readable, so old bills and history never break.
  const ID_RE = /^(?:OG|LH)-[A-Z0-9]{6,10}$/;
  const newOrderId = () => `OG-${randomString(10)}`;
  const validId = (id) => typeof id === 'string' && ID_RE.test(id);
  // Delivery code: 4 digits the customer hands to the delivery partner, who types it into the admin console to close the order.
  const validOtp = (s) => typeof s === 'string' && /^\d{4}$/.test(s);
  const newOtp = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
  /* ---------- App-scoped storage and clock ---------- */
  let prefix = 'lh.';
  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(prefix + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(prefix + key, JSON.stringify(value)); return true; } catch (e) { return false; }
    },
    del(key) { try { localStorage.removeItem(prefix + key); } catch (e) { /* storage unavailable */ } }
  };
  const now = () => Date.now();

  /* ---------- Tiny event emitter ---------- */
  const handlers = {};
  const on = (event, fn) => { (handlers[event] || (handlers[event] = [])).push(fn); };
  const emit = (event, data) => (handlers[event] || []).slice().forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });

  /* ---------- Order and event validation ---------- */
  function priceLines(lines, ts = now()) {
    const merged = new Map();
    (Array.isArray(lines) ? lines : []).slice(0, 60).forEach((line) => {
      const id = Array.isArray(line) ? line[0] : line && line.id;
      const qty = Math.floor(Number(Array.isArray(line) ? line[1] : line && line.qty));
      if (!ITEMS.has(id) || !(qty >= 1 && qty <= 25)) return;
      merged.set(id, Math.min(25, (merged.get(id) || 0) + qty));
    });
    const it = [...merged.entries()];
    const total = it.reduce((sum, [id, qty]) => sum + priceAt(id, ts) * qty, 0);
    return { it, total };
  }

  const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

  /* ---------- Counter billing: payment modes, GST maths, financial-year bill numbers ---------- */
  const PAY_MODES = ['cash', 'upi', 'card'];
  const r2 = (n) => Math.round(n * 100) / 100;
  // sub = items total, disc = flat rupee discount, gr = GST % (0 = none), gx = GST added on top (true) or already inside the prices (false).
  // CGST and SGST are always equal halves; tax is rounded to the paisa (exclusive: to the rupee, so the total stays whole rupees).
  function counterTotals(sub, disc, gr, gx) {
    const d = Math.min(Math.max(0, Math.floor(Number(disc)) || 0), Math.max(0, sub - 1));
    const taxable = sub - d;
    const rate = Math.min(28, Math.max(0, Number(gr) || 0));
    if (!rate) return { sub, disc: d, base: taxable, rate: 0, cgst: 0, sgst: 0, tax: 0, total: taxable };
    if (gx) {
      const tax = Math.round((taxable * rate) / 100);
      return { sub, disc: d, base: taxable, rate, cgst: tax / 2, sgst: tax / 2, tax, total: taxable + tax };
    }
    const half = Math.floor(((taxable * rate) / (100 + rate)) * 50) / 100;
    return { sub, disc: d, base: r2(taxable - half * 2), rate, cgst: half, sgst: half, tax: r2(half * 2), total: taxable };
  }
  // Indian financial year (April to March) of a timestamp, as '2627'.
  function fyOf(ts) {
    const d = new Date(ts + 330 * 60000);
    const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
    return `${String(y % 100).padStart(2, '0')}${String((y + 1) % 100).padStart(2, '0')}`;
  }
  const billNo = (k) => `OGC/${String(Math.floor(k / 1e6))}/${String(k % 1e6).padStart(6, '0')}`;

  function validateOrder(o) {
    if (!o || !validId(o.id)) return null;
    let ts = Number(o.ts);
    if (!Number.isFinite(ts) || ts > now() + 86400000) ts = now();
    const { it, total } = priceLines(o.it, ts);
    if (!it.length) return null;
    const phone = String(o.p ?? '').replace(/[^\d+]/g, '').slice(0, 15);
    const counter = o.src === 'counter';
    const svc = o.svc === 'take' ? 'take' : o.svc === 'deliver' && !counter ? 'deliver' : 'dine';
    const name = clean(o.n, 40) || (counter ? 'Walk-in' : '');
    const digits = phone.replace(/\D/g, '').length;
    if (!name || (counter ? digits > 0 && digits < 7 : digits < (svc === 'deliver' ? 10 : 7))) return null;
    const em = clean(o.em, 80).toLowerCase();
    const out = {
      id: o.id, ts, n: name, p: phone, em: EMAIL_RE.test(em) ? em : '', nt: clean(o.nt, 140), it, total,
      pay: o.pay === 'counter' ? 'counter' : 'upi', svc, tbl: svc === 'dine' ? clean(o.tbl, 8) : ''
    };
    if (counter) {
      const pm = PAY_MODES.includes(o.pm) ? o.pm : 'cash';
      const gr = Math.round(Math.min(28, Math.max(0, Number(o.gr) || 0)) * 100) / 100;
      const t = counterTotals(total, o.disc, gr, !!o.gx);
      const tn = Math.floor(Number(o.tn));
      Object.assign(out, { src: 'counter', bn: clean(o.bn, 20), pm, pay: pm === 'upi' ? 'upi' : 'counter', disc: t.disc, total: t.total });
      if (/^[A-Z0-9]{4,16}$/.test(String(o.cp))) out.cp = o.cp;
      if (gr) Object.assign(out, { gr, gx: !!o.gx, gs: clean(o.gs, 15).toUpperCase() });
      if (pm === 'cash' && tn >= t.total && tn <= 1000000) out.tn = tn;
      return out;
    }
    if (svc === 'deliver') {
      const addr = clean(o.addr, 200);
      if (addr.length < 8 || !inRange(o.lat, o.lng)) return null;
      Object.assign(out, { addr, lat: r5(o.lat), lng: r5(o.lng) });
      out.fee = deliveryFee(fromShopKm(out.lat, out.lng));
      out.total += out.fee;
      if (validOtp(o.otp)) out.otp = o.otp;
    }
    // Coupon discount, written only by the relay Worker (or the counter's claimed coupon); the rules refuse these fields on customer orders.
    const cpn = String(o.cp || '').toUpperCase();
    const dsc = Math.floor(Number(o.disc)) || 0;
    if (/^[A-Z0-9]{4,16}$/.test(cpn) && dsc > 0) { out.cp = cpn; out.disc = Math.min(dsc, out.total - 1); out.total -= out.disc; }
    return out;
  }

  /* Customer feedback on a finished order: one service rating, optional per-item ratings (1 to 5 stars) and a comment. */
  const stars = (n) => { const v = Math.floor(Number(n)); return v >= 1 && v <= 5 ? v : 0; };
  function validateFeedback(f) {
    if (!f || !validId(f.id)) return null;
    const sr = stars(f.sr);
    if (!sr) return null;
    const seen = new Set();
    const ir = [];
    (Array.isArray(f.ir) ? f.ir : []).slice(0, 60).forEach((x) => {
      const id = Array.isArray(x) ? x[0] : x && x.id;
      const n = stars(Array.isArray(x) ? x[1] : x && x.n);
      if (ITEMS.has(id) && n && !seen.has(id)) { seen.add(id); ir.push([id, n]); }
    });
    let ts = Number(f.ts);
    if (!Number.isFinite(ts) || ts > now() + 86400000) ts = now();
    return { id: f.id, ts, n: clean(f.n, 40), svc: f.svc === 'take' ? 'take' : f.svc === 'deliver' ? 'deliver' : 'dine', sr, ir, c: clean(f.c, 300) };
  }

  /* ---------- Event bookings (parties, celebrations, meetups): Rs 1000 per hour + Rs 500 cleaning + optional Rs 500 basic decoration ---------- */
  // Times are minutes after midnight. The rules in firestore.rules repeat these limits and prices.
  const EVENT = { RATE: 1000, CLEAN: 500, DECOR: 500, MIN_H: 1, MAX_H: 12, OPEN: 480, LAST_START: 1380, CLOSE: 1440, STEP: 30, MAX_GUESTS: 100, DAYS: 180 };
  const EVENT_TYPES = [
    { id: 'bday', label: 'Birthday Party', icon: '🎂' },
    { id: 'anniv', label: 'Anniversary Celebration', icon: '💞' },
    { id: 'success', label: 'Success Meetup', icon: '🏆' },
    { id: 'together', label: 'Get-together / Reunion', icon: '🥂' },
    { id: 'shower', label: 'Baby Shower', icon: '🍼' },
    { id: 'corp', label: 'Corporate Meeting', icon: '💼' },
    { id: 'other', label: 'Other Celebration', icon: '🎉' }
  ];
  const EVENT_TYPE = new Map(EVENT_TYPES.map((t) => [t.id, t]));
  const EVENT_STATUS = {
    pending: { label: 'Awaiting confirmation', short: 'Pending', color: '#f59e0b' },
    confirmed: { label: 'Confirmed', short: 'Confirmed', color: '#22c55e' },
    declined: { label: 'Declined', short: 'Declined', color: '#ef4444' },
    cancelled: { label: 'Cancelled', short: 'Cancelled', color: '#9ca3af' },
    completed: { label: 'Completed', short: 'Done', color: '#3b82f6' }
  };
  const EVENT_NEXT = { pending: ['confirmed', 'declined'], confirmed: ['completed', 'cancelled'], declined: [], cancelled: [], completed: [] };
  const newEventId = () => `EV-${randomString(10)}`;
  const validEventId = (id) => typeof id === 'string' && /^EV-[A-Z0-9]{6,10}$/.test(id);
  const pad2 = (n) => String(n).padStart(2, '0');
  const IST_MS = 330 * 60000;
  // Business dates always use the cafe's day (Asia/Kolkata), even when an admin device travels or has a skew clock.
  const dateKey = (d) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
  const parseDateKey = (s) => new Date(`${s}T00:00:00+05:30`);
  const validDateKey = (s) => typeof s === 'string' && /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s) && dateKey(parseDateKey(s)) === s;
  // Today up to EVENT.DAYS ahead.
  const inEventWindow = (s) => {
    if (!validDateKey(s)) return false;
    const today = dateKey(new Date(now()));
    const days = Math.round((parseDateKey(s) - parseDateKey(today)) / 86400000);
    return days >= 0 && days <= EVENT.DAYS;
  };
  const clock = (min) => { const h = Math.floor(min / 60) % 24; return `${h % 12 || 12}:${pad2(min % 60)} ${h < 12 ? 'AM' : 'PM'}`; };
  const eventRange = (st, h) => `${clock(st)} - ${clock(st + 60 * h)}`;
  const eventQuote = (hours, decor) => {
    const h = Math.floor(Number(hours)) || 0;
    const rent = EVENT.RATE * h, dec = decor ? EVENT.DECOR : 0;
    return { hours: h, rent, clean: EVENT.CLEAN, decor: dec, total: rent + EVENT.CLEAN + dec };
  };
  const slotStr = (a, b) => `${a}-${b}`;
  const parseSlot = (s) => {
    const m = /^(\d{1,4})-(\d{1,4})$/.exec(String(s));
    const a = m ? Number(m[1]) : 0, b = m ? Number(m[2]) : 0;
    return m && a < b && b <= EVENT.CLOSE ? [a, b] : null;
  };
  const slotsClash = (st, h, slots) => (slots || []).find(([a, b]) => st < b && a < st + 60 * h) || null;

  function validateEvent(e) {
    if (!e || !validEventId(e.id)) return null;
    const name = clean(e.n, 40);
    const phone = String(e.p ?? '').replace(/[^\d+]/g, '').slice(0, 15);
    const h = Math.floor(Number(e.h)), st = Math.floor(Number(e.st)), g = Math.floor(Number(e.g));
    if (!name || phone.replace(/\D/g, '').length < 10 || !EVENT_TYPE.has(e.ty) || !validDateKey(e.d)) return null;
    if (!(h >= EVENT.MIN_H && h <= EVENT.MAX_H) || !(g >= 1 && g <= EVENT.MAX_GUESTS)) return null;
    if (!(st >= EVENT.OPEN && st <= EVENT.LAST_START && st % EVENT.STEP === 0 && st + 60 * h <= EVENT.CLOSE)) return null;
    let ts = Number(e.ts);
    if (!Number.isFinite(ts) || ts > now() + 86400000) ts = now();
    const dec = e.dec === true;
    return { id: e.id, ts, n: name, p: phone, ty: e.ty, g, d: e.d, st, h, dec, nt: clean(e.nt, 200), total: eventQuote(h, dec).total };
  }

  /* ---------- Free perks: parking tokens and kids play-area tokens ----------
     Both are free amenities the owner switches on from the console (config/perks). A parking token is issued at once;
     a play-area token is a request the admin approves, then marks when play starts and ends so the parent sees the
     time their children spent in the play area. */
  const PARK_STATUS = {
    active: { label: 'Parked', short: 'Parked', color: '#22c55e' },
    out: { label: 'Car collected', short: 'Collected', color: '#9ca3af' }
  };
  const PARK_NEXT = { active: ['out'], out: ['active'] };
  const KIDS_STATUS = {
    pending: { label: 'Awaiting approval', short: 'Pending', color: '#f59e0b' },
    approved: { label: 'Approved - show this at the play area', short: 'Approved', color: '#22c55e' },
    playing: { label: 'In the play area', short: 'Playing', color: '#3b82f6' },
    done: { label: 'Play session ended', short: 'Finished', color: '#9ca3af' },
    declined: { label: 'Declined', short: 'Declined', color: '#ef4444' },
    cancelled: { label: 'Cancelled', short: 'Cancelled', color: '#9ca3af' }
  };
  const KIDS_NEXT = { pending: ['approved', 'declined', 'cancelled'], approved: ['playing', 'cancelled'], playing: ['done'], declined: [], cancelled: [], done: [] };
  const KIDS_MAX = 6;
  const newParkingId = () => `PK-${randomString(10)}`;
  const newKidsId = () => `KD-${randomString(10)}`;
  const validParkingId = (id) => typeof id === 'string' && /^PK-[A-Z0-9]{6,10}$/.test(id);
  const validKidsId = (id) => typeof id === 'string' && /^KD-[A-Z0-9]{6,10}$/.test(id);

  function validateParking(p) {
    if (!p || !validParkingId(p.id)) return null;
    const n = clean(p.n, 40);
    const phone = String(p.p ?? '').replace(/[^\d+]/g, '').slice(0, 15);
    if (!n || phone.replace(/\D/g, '').length < 10) return null;
    let ts = Number(p.ts);
    if (!Number.isFinite(ts) || ts > now() + 86400000) ts = now();
    return { id: p.id, ts, n, p: phone, veh: clean(p.veh, 16) };
  }

  function validateKids(k) {
    if (!k || !validKidsId(k.id)) return null;
    const n = clean(k.n, 40);
    const phone = String(k.p ?? '').replace(/[^\d+]/g, '').slice(0, 15);
    const g = Math.floor(Number(k.g));
    if (!n || phone.replace(/\D/g, '').length < 10 || !(g >= 1 && g <= KIDS_MAX)) return null;
    let ts = Number(k.ts);
    if (!Number.isFinite(ts) || ts > now() + 86400000) ts = now();
    return { id: k.id, ts, n, p: phone, g, nt: clean(k.nt, 80) };
  }

  // Time the children spent in the play area: ps (start) to pe (end), or up to now while the session is running.
  function playMs(k, at) {
    const ps = Number(k && k.ps) || 0;
    if (!ps) return 0;
    const pe = Number(k && k.pe) || 0;
    return Math.max(0, (pe || Math.max(Number(at) || now(), ps)) - ps);
  }
  const durStr = (ms) => {
    const m = Math.floor((Number(ms) || 0) / 60000);
    return m < 1 ? 'under a minute' : `${m >= 60 ? `${Math.floor(m / 60)} h ` : ''}${m % 60} min`;
  };

  /* ---------- Config shared by the admin (store open, sold-out items, prep time) ---------- */
  const THEMES = [
    { id: 'ember', name: 'OG Ember', mode: 'dark', desc: 'Signature obsidian with ember orange & leaf green', swatches: ['#07070c', '#ff6a3d', '#2fd465'] },
    { id: 'ivory', name: 'Warm Ivory', mode: 'light', desc: 'Editorial alabaster with burnt coral & botanical green', swatches: ['#faf8f4', '#e0502a', '#12a83f'] },
    { id: 'obsidian', name: 'Obsidian Gold', mode: 'dark', desc: 'Luxury noir with champagne gold & emerald', swatches: ['#09090b', '#d9a84e', '#4ade80'] },
    { id: 'midnight', name: 'Midnight Cobalt', mode: 'dark', desc: 'Deep slate navy with electric cobalt & cyan', swatches: ['#060b16', '#4f8cff', '#2dd4bf'] },
    { id: 'matcha', name: 'Matcha Zen', mode: 'dark', desc: 'Botanical forest dark with matcha & warm yuzu', swatches: ['#07100c', '#34d399', '#fbbf24'] },
    { id: 'velvet', name: 'Velvet Berry', mode: 'dark', desc: 'Rich plum noir with rose magenta & peach', swatches: ['#0e0711', '#f43f8e', '#fb923c'] },
    { id: 'sage', name: 'Botanical Daylight', mode: 'light', desc: 'Organic sage cream with emerald & terracotta', swatches: ['#f4f7f4', '#16805c', '#d96b27'] },
    { id: 'nordic', name: 'Nordic Frost', mode: 'light', desc: 'Clean porcelain light with cobalt blue & teal', swatches: ['#f5f7fb', '#2563eb', '#0d9488'] }
  ];
  const THEME_MAP = new Map(THEMES.map((t) => [t.id, t]));
  const validTheme = (id) => (typeof id === 'string' && THEME_MAP.has(id) ? id : 'ember');
  function applyTheme(id) {
    const t = THEME_MAP.get(validTheme(id));
    const root = document.documentElement;
    root.dataset.theme = t.mode;
    if (t.id === 'ember' || t.id === 'ivory') delete root.dataset.skin;
    else root.dataset.skin = t.id;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t.swatches[0]);
    return t;
  }

  let cfg = { open: true, oos: [], prep: 12, note: '', del: true, theme: 'ember', ts: 0 };
  let lastClr = 0;
  let lastWipe = 0;
  // Event bookings: the admin switches them on and publishes the time slots already taken (busy[date] = [[from, to], ...]).
  let evCfg = { on: false, busy: {}, ts: 0 };

  /* ---------- Firebase ---------- */
  const relayState = { orders: false, ops: false };
  const connWhy = { orders: '', ops: '' };
  let inflight = 0;
  const emitRelay = () => emit('relay', { ...relayState, queued: inflight, why: { ...connWhy } });

  // Meta CSP cannot set frame-ancestors, so refuse to run inside another site's frame (clickjacking).
  if (window.top !== window.self) {
    document.documentElement.style.display = 'none';
    try { window.top.location = window.self.location; } catch (e) { /* cross-origin top */ }
    throw new Error('Framing is not allowed');
  }

  let fb = null;
  function firebase() {
    if (fb) return fb;
    const FB = window.LH_FB;
    const config = window.LH_FIREBASE;
    if (!FB || !config || !config.projectId) throw new Error('Firebase is not configured');
    const app = FB.initializeApp(config);
    let db;
    try {
      db = FB.initializeFirestore(app, { localCache: FB.persistentLocalCache({ tabManager: FB.persistentMultipleTabManager() }) });
    } catch (e) { db = FB.getFirestore(app); }
    let auth;
    try { auth = FB.initializeAuth(app, { persistence: [FB.indexedDBLocalPersistence, FB.browserLocalPersistence] }); } catch (e) { auth = FB.getAuth(app); }
    fb = { app, db, auth };
    return fb;
  }

  let authReady = null;
  const authInit = () => authReady || (authReady = new Promise((resolve) => {
    const off = window.LH_FB.onAuthStateChanged(firebase().auth, () => { off(); resolve(); });
  }));
  async function ensureUser() {
    await authInit();
    const { auth } = firebase();
    return auth.currentUser || (await window.LH_FB.signInAnonymously(auth)).user;
  }
  async function adminUser() {
    await authInit();
    const u = firebase().auth.currentUser;
    return u && !u.isAnonymous ? u : null;
  }
  const adminAuth = {
    current: adminUser,
    async signIn(email, password) { return (await window.LH_FB.signInWithEmailAndPassword(firebase().auth, email, password)).user; },
    async signOut() { await authInit(); await window.LH_FB.signOut(firebase().auth); }
  };

  // Resolves after 8 s even if offline: the write stays queued in the local cache and syncs later.
  function write(promise) {
    inflight++;
    emitRelay();
    const done = promise.finally(() => { inflight--; emitRelay(); });
    return Promise.race([done, new Promise((resolve) => setTimeout(resolve, 8000))]);
  }

  const toDoc = (o) => ({ id: o.id, n: o.n, p: o.p, ...(o.em ? { em: o.em } : {}), nt: o.nt, it: o.it.map(([id, q]) => `${id}:${q}`), total: o.total, pay: o.pay, svc: o.svc, tbl: o.tbl, ...(o.svc === 'deliver' ? { addr: o.addr, lat: o.lat, lng: o.lng, fee: o.fee, ...(o.otp ? { otp: o.otp } : {}) } : {}),
    ...(o.src === 'counter' ? { src: 'counter', bn: o.bn, pm: o.pm, disc: o.disc, ...(o.cp ? { cp: o.cp } : {}), ...(o.gr ? { gr: o.gr, gx: o.gx, gs: o.gs } : {}), ...(o.tn ? { tn: o.tn } : {}) } : {}) });
  const fromDoc = (d) => validateOrder({
    id: d.id, ts: d.at && d.at.toMillis ? d.at.toMillis() : now(), n: d.n, p: d.p, em: d.em, nt: d.nt, pay: d.pay, svc: d.svc, tbl: d.tbl,
    addr: d.addr, lat: d.lat, lng: d.lng, otp: d.otp, src: d.src, bn: d.bn, pm: d.pm, disc: d.disc, gr: d.gr, gx: d.gx, gs: d.gs, tn: d.tn, cp: d.cp,
    it: (Array.isArray(d.it) ? d.it : []).map((s) => { const i = String(s).lastIndexOf(':'); return [String(s).slice(0, i), Number(String(s).slice(i + 1))]; })
  });

  /* ---------- Background notifications (Web Push through the relay Worker) ---------- */
  const pushCfg = () => window.LH_PUSH || {};
  const pushSupported = () => !!(pushCfg().key && pushCfg().url) && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && location.protocol === 'https:';
  // 'unsupported', 'denied', 'default' (not asked yet) or 'granted'
  const pushPermission = () => (pushSupported() ? Notification.permission : 'unsupported');
  const keyBytes = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

  let relayWhy = '';
  async function relayPost(path, body, asAdmin) {
    const url = pushCfg().url;
    if (!url) return false;
    try {
      const user = asAdmin ? await adminUser() : await ensureUser();
      if (!user) { relayWhy = 'not signed in'; return false; }
      const res = await fetch(`${url}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      relayWhy = res.ok ? '' : `${res.status} ${(await res.text().catch(() => '')).slice(0, 160)}`.trim();
      return res.ok;
    } catch (e) { relayWhy = `network: ${String((e && e.message) || e).slice(0, 80)}`; return false; }
  }

  // When the service worker last received a push on this device (it records that itself), or 0.
  async function pushLastSeen() {
    try { const r = await (await caches.open('lh-meta')).match('push-last'); return r ? Number((await r.json()).t) || 0 : 0; } catch (e) { return 0; }
  }

  async function pushSubscription(create) {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('No service worker')), 5000))]);
    const key = keyBytes(pushCfg().key);
    let sub = await reg.pushManager.getSubscription();
    const cur = sub && sub.options && sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (cur && (cur.length !== key.length || cur.some((b, i) => b !== key[i]))) { await sub.unsubscribe(); sub = null; }
    if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return sub;
  }

  /* Turns notifications on for this device: role 'admin' (the signed-in console) or 'shop' with the id of the order or booking to follow.
     With ask it prompts for permission (call it from a tap); without, it only refreshes a device that already agreed. Returns on, denied, default, unsupported or error. */
  async function pushEnable(role, id, ask) {
    if (!pushSupported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission !== 'granted') {
      if (!ask) return 'default';
      if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'denied' : 'default';
    }
    try {
      const sub = await pushSubscription(true);
      const ok = await relayPost('/push/sub', { role, ...(id ? { id, k: validEventId(id) ? 'event' : 'order' } : {}), sub: sub.toJSON() }, role === 'admin');
      if (!ok) return 'error';
      if (role === 'admin') { store.set('pushAdmin', true); store.set('pushOff', false); }
      return 'on';
    } catch (e) { return 'error'; }
  }

  // Asks the browser for notification permission only (call it from a tap); orders and bookings register themselves afterwards.
  async function pushAllow() {
    if (!pushSupported()) return 'unsupported';
    if (Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) { /* ask again later */ } }
    return Notification.permission;
  }

  // A one-line report of what stands between a push and the screen on this device, ending with a local notification that needs no network.
  async function pushCheck() {
    if (!pushSupported()) return 'This browser cannot receive background notifications.';
    const out = [`permission: ${Notification.permission}`];
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      out.push(reg && reg.active ? 'service worker: running' : 'service worker: not running');
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      out.push(sub ? `subscription: yes (${new URL(sub.endpoint).host})` : 'subscription: none');
      const t = await pushLastSeen();
      out.push(t ? `last push received: ${new Date(t).toLocaleString()}` : 'last push received: never');
      if (reg && Notification.permission === 'granted') {
        await reg.showNotification("OG Box", { body: 'If you can read this, this device can show notifications.', tag: 'local-check', icon: 'assets/icon-192.png' });
        out.push('local notification: shown');
      }
    } catch (e) { out.push(`problem: ${String((e && e.message) || e).slice(0, 80)}`); }
    return out.join(' | ');
  }

  async function pushDisable() {
    store.set('pushAdmin', false);
    store.set('pushOff', true); // an explicit opt-out: the console no longer re-subscribes by itself
    if (!pushSupported()) return;
    try {
      const sub = await pushSubscription(false);
      if (!sub) return;
      await relayPost('/push/unsub', { endpoint: sub.endpoint }, true);
      await sub.unsubscribe();
    } catch (e) { /* nothing to undo */ }
  }

  async function pushTest() {
    if (!pushSupported() || Notification.permission !== 'granted') return false;
    try { return await relayPost('/push/test', { sub: (await pushSubscription(true)).toJSON() }, true); } catch (e) { return false; }
  }

  // Best effort and silent: tells the relay about a new order, booking or cancellation so it can alert the admin devices. Retries while the write may still be queued.
  async function pushReport(k, id) {
    if (!pushCfg().url) return;
    for (const wait of [0, 8000, 30000]) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (await relayPost('/push/notify', { k, id })) return;
    }
  }
  const PUSH_ORDER = ['accepted', 'cooking', 'ready', 'out', 'completed', 'rejected'];
  const PUSH_EVENT = ['confirmed', 'declined', 'cancelled', 'completed'];
  const pushStatus = (k, id, s, r) => { if (pushCfg().url && (k === 'event' ? PUSH_EVENT : PUSH_ORDER).includes(s)) relayPost('/push/status', { k, id, s, r: clean(r, 80) }, true); };

  async function publishOrder(draft) {
    const order = validateOrder({ ...draft, id: draft.id || newOrderId(), ts: now(), otp: draft.svc === 'deliver' ? (validOtp(draft.otp) ? draft.otp : newOtp()) : undefined });
    if (!order) throw new Error('Invalid order');
    const user = await ensureUser();
    const { db } = firebase();
    const send = () => window.LH_FB.setDoc(window.LH_FB.doc(db, 'orders', order.id), { ...toDoc(order), uid: user.uid, at: window.LH_FB.serverTimestamp() });
    let acknowledged = false;
    const submit = async () => {
      const sent = send();
      sent.then(() => { acknowledged = true; }, () => {});
      await Promise.race([sent, new Promise((resolve) => setTimeout(resolve, 8000))]);
    };
    try { await submit(); } catch (e) {
      if (!(order.otp && e && e.code === 'permission-denied')) throw e;
      // Rules published before delivery codes existed refuse the extra field: place the order without a code (closed manually) rather than lose it.
      delete order.otp;
      await submit();
    }
    order.pending = !acknowledged;
    pushReport('order', order.id);
    return order;
  }

  /* Counter bills: the console writes the order itself (admin sign-in, works even when online ordering is closed), already accepted and paid.
     The bill number is a create-only claim in counters/{fy}{seq}: a second device racing for the same number is refused by the rules and takes the next one. */
  async function claimBill(admin) {
    const FB = window.LH_FB;
    const { db } = firebase();
    const base = Number(fyOf(now())) * 1e6;
    const snap = await FB.getDocs(FB.query(FB.collection(db, 'counters'), FB.orderBy('k', 'desc'), FB.limit(1)));
    let k = base + 1;
    snap.docs.forEach((d) => { const last = Number(d.data().k); if (last >= base && last < base + 1e6) k = last + 1; });
    for (let i = 0; i < 6; i++, k++) {
      const sent = FB.setDoc(FB.doc(db, 'counters', String(k)), { k, at: FB.serverTimestamp(), by: admin.uid });
      sent.catch(() => {});
      try {
        await Promise.race([sent, new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Timed out'), { code: 'deadline-exceeded' })), 8000))]);
        return billNo(k);
      } catch (e) {
        if (!e || e.code !== 'permission-denied') throw new Error('Billing needs an internet connection to number the bill. Try again when online.');
      }
    }
    throw new Error('Could not get a bill number. Publish the latest Firestore rules (counters).');
  }

  async function publishCounterOrder(draft) {
    const admin = await adminUser();
    if (!admin) throw new Error('Console is locked');
    if (!validateOrder({ ...draft, src: 'counter', id: 'OG-CHECK2' })) throw new Error('Invalid order');
    const id = newOrderId();
    let d = draft;
    // A coupon is reserved by the relay first (it enforces limits atomically); the reservation is given back if the bill cannot be written.
    if (draft.cp) {
      const r = await couponClaim({ cp: String(draft.cp).toUpperCase(), id, it: draft.it, svc: draft.svc, p: draft.p });
      if (!r.ok) throw new Error(r.reason || 'The coupon could not be applied');
      d = { ...draft, cp: r.cp, disc: r.disc };
    }
    try {
      const bn = await claimBill(admin);
      const order = validateOrder({ ...d, src: 'counter', bn, id, ts: now() });
      const FB = window.LH_FB;
      const { db } = firebase();
      const ts = now();
      const batch = FB.writeBatch(db);
      batch.set(FB.doc(db, 'orders', order.id), { ...toDoc(order), uid: admin.uid, at: FB.serverTimestamp() });
      batch.set(FB.doc(db, 'status', order.id), { s: 'accepted', r: '', ts, u: ts, v: true, pts: ts });
      await write(batch.commit());
      return order;
    } catch (e) {
      if (d.cp) couponRelease(id);
      throw e;
    }
  }

  /* Business details printed on bills and the GST set-up, shared by every console device (config/biz is public like the other config docs). */
  const BIZ_DEFAULT = { name: 'OG Box', ph: '9003061876', addr: 'OG BOX Cafe', gstin: '', fssai: '', ft: 'Thank you! Visit again.', upi: '', gon: false, gr: 5, gx: false, ts: 0 };
  let biz = { ...BIZ_DEFAULT, ...store.get('biz', {}) };
  function cleanBiz(d) {
    const rate = Math.round(Math.min(28, Math.max(0, Number(d.gr) || 0)) * 100) / 100;
    return {
      name: clean(d.name, 40) || BIZ_DEFAULT.name, ph: clean(d.ph, 20), addr: clean(d.addr, 120), gstin: clean(d.gstin, 15).toUpperCase(), fssai: clean(d.fssai, 14),
      ft: clean(d.ft, 80), upi: clean(d.upi, 60), gon: d.gon === true && rate > 0, gr: rate, gx: d.gx === true, ts: Number(d.ts) || 0
    };
  }
  function applyBizDoc(d) {
    const next = cleanBiz(d || {});
    if (next.ts < biz.ts) return;
    biz = next;
    store.set('biz', biz);
    emit('biz', biz);
  }

  async function publishBiz(f) {
    if (!(await adminUser())) throw new Error('Console is locked');
    const FB = window.LH_FB;
    const next = { ...cleanBiz(f), ts: now() };
    await write(FB.setDoc(FB.doc(firebase().db, 'config', 'biz'), next));
    applyBizDoc(next);
    return next;
  }

  // Writes the cancelled status for the caller's own order. Unlike other writes this waits for the server, so a refusal (window closed) is reported.
  async function cancelOrder(o) {
    if (!o || !validId(o.id)) throw new Error('Invalid order');
    await ensureUser();
    const FB = window.LH_FB;
    const ts = now();
    const sent = FB.setDoc(FB.doc(firebase().db, 'status', o.id), { s: 'rejected', r: CANCEL.REASON, ts, u: ts }, { merge: true });
    sent.catch(() => {});
    await Promise.race([sent, new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Timed out'), { code: 'deadline-exceeded' })), 8000))]);
    pushReport('cancel', o.id);
    return ts;
  }

  const fromFeedbackDoc = (d) => validateFeedback({
    id: d.id, ts: d.at && d.at.toMillis ? d.at.toMillis() : now(), n: d.n, svc: d.svc, sr: d.sr, c: d.c,
    ir: (Array.isArray(d.ir) ? d.ir : []).map((s) => { const i = String(s).lastIndexOf(':'); return [String(s).slice(0, i), Number(String(s).slice(i + 1))]; })
  });

  // One feedback per order (the rules refuse updates). The order must be the caller's own and already completed.
  async function publishFeedback(order, f) {
    const v = validateFeedback({ ...f, id: order && order.id, n: order && order.n, svc: order && order.svc });
    if (!v) throw new Error('Invalid feedback');
    const user = await ensureUser();
    const { db } = firebase();
    const FB = window.LH_FB;
    await write(FB.setDoc(FB.doc(db, 'feedback', v.id), {
      id: v.id, uid: user.uid, at: FB.serverTimestamp(), n: v.n, svc: v.svc, sr: v.sr, ir: v.ir.map(([id, n]) => `${id}:${n}`), ...(v.c ? { c: v.c } : {})
    }));
    return v;
  }

  const toEventDoc = (e) => ({ id: e.id, n: e.n, p: e.p, ty: e.ty, g: e.g, d: e.d, st: e.st, h: e.h, dec: e.dec, total: e.total, ...(e.nt ? { nt: e.nt } : {}) });
  const fromEventDoc = (d) => validateEvent({ ...d, ts: d.at && d.at.toMillis ? d.at.toMillis() : now() });
  const fromParkingDoc = (d) => validateParking({ id: d.id, ts: d.at && d.at.toMillis ? d.at.toMillis() : now(), n: d.n, p: d.p, veh: d.veh });
  const fromKidsDoc = (d) => validateKids({ id: d.id, ts: d.at && d.at.toMillis ? d.at.toMillis() : now(), n: d.n, p: d.p, g: d.g, nt: d.nt });

  // A booking is only a request until the admin confirms it. The rules check the price and the shape; the admin console checks clashes.
  async function publishEvent(draft) {
    const ev = validateEvent({ ...draft, id: draft.id || newEventId(), ts: now() });
    if (!ev || !inEventWindow(ev.d)) throw new Error('Invalid event booking');
    const user = await ensureUser();
    const { db } = firebase();
    const FB = window.LH_FB;
    await write(FB.setDoc(FB.doc(db, 'events', ev.id), { ...toEventDoc(ev), uid: user.uid, at: FB.serverTimestamp() }));
    pushReport('event', ev.id);
    return ev;
  }

  // A parking token is issued at once (free parking for the visit). A play-area token waits for the admin's approval.
  async function publishParking(draft) {
    const pk = validateParking({ ...draft, id: draft.id || newParkingId(), ts: now() });
    if (!pk) throw new Error('Invalid parking token');
    const user = await ensureUser();
    const { db } = firebase();
    const FB = window.LH_FB;
    await write(FB.setDoc(FB.doc(db, 'parking', pk.id), { id: pk.id, n: pk.n, p: pk.p, ...(pk.veh ? { veh: pk.veh } : {}), uid: user.uid, at: FB.serverTimestamp() }));
    return pk;
  }

  async function publishKids(draft) {
    const kd = validateKids({ ...draft, id: draft.id || newKidsId(), ts: now() });
    if (!kd) throw new Error('Invalid play-area token');
    const user = await ensureUser();
    const { db } = firebase();
    const FB = window.LH_FB;
    await write(FB.setDoc(FB.doc(db, 'kids', kd.id), { id: kd.id, n: kd.n, p: kd.p, g: kd.g, ...(kd.nt ? { nt: kd.nt } : {}), uid: user.uid, at: FB.serverTimestamp() }));
    return kd;
  }

  const finalStatus = new Map();
  async function clearBoard(ts) {
    const FB = window.LH_FB;
    const { db } = firebase();
    await write(FB.setDoc(FB.doc(db, 'config', 'store'), { clr: ts }, { merge: true }));
    for (;;) {
      const snap = await FB.getDocs(FB.query(FB.collection(db, 'orders'), FB.limit(200)));
      if (snap.empty) break;
      const batch = FB.writeBatch(db);
      snap.docs.forEach((d) => {
        batch.delete(d.ref);
        if (finalStatus.get(d.id)) batch.delete(FB.doc(db, 'status', d.id));
      });
      await batch.commit();
      if (snap.size < 200) break;
    }
  }

  // Deletes every order, rating, booking and email record, then tells all devices (config/store.wipe) to drop their saved copies.
  async function wipeStorefront(ts) {
    const FB = window.LH_FB;
    const { db } = firebase();
    await write(FB.setDoc(FB.doc(db, 'config', 'store'), { clr: ts, wipe: ts }, { merge: true }));
    for (const col of ['orders', 'feedback', 'events', 'evstatus', 'status', 'mail', 'mailq', 'parking', 'pstatus', 'kids', 'kstatus']) {
      for (;;) {
        const snap = await FB.getDocs(FB.query(FB.collection(db, col), FB.limit(200)));
        if (snap.empty) break;
        const batch = FB.writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        if (snap.size < 200) break;
      }
    }
  }

  async function publishAdmin(f) {
    const admin = await adminUser();
    if (!admin) throw new Error('Console is locked');
    const FB = window.LH_FB;
    const { db } = firebase();
    const ts = now();
    if (f.k === 'st') {
      if (!validId(f.id) || !Object.hasOwn(STATUS, f.s)) throw new Error('Invalid status');
      // A finished order stops exposing the rider's position.
      const wipe = f.s === 'completed' || f.s === 'rejected' ? { lat: null, lng: null, acc: null, lts: null } : {};
      const how = f.s === 'completed' && (f.how === 'otp' || f.how === 'manual') ? { how: f.how } : {};
      const saved = await write(FB.setDoc(FB.doc(db, 'status', f.id), { s: f.s, r: clean(f.r, 80), ts, u: ts, ...how, ...wipe }, { merge: true }));
      pushStatus('order', f.id, f.s, f.r);
      // The status write may still be queued, so a refusal is retried once.
      if (f.s === 'rejected') couponRelease(f.id).then((r) => { if (r.status === 403) setTimeout(() => couponRelease(f.id), 8000); }).catch(() => {});
      return saved;
    }
    if (f.k === 'loc') {
      const ids = (Array.isArray(f.ids) ? f.ids : [f.id]).filter(validId).slice(0, 10);
      if (!ids.length || !validPoint(f.lat, f.lng)) throw new Error('Invalid location');
      const acc = Math.min(9999, Math.max(0, Math.round(Number(f.acc)) || 0));
      return write(Promise.all(ids.map((id) => FB.setDoc(FB.doc(db, 'status', id), { lat: r5(f.lat), lng: r5(f.lng), acc, lts: ts, u: ts }, { merge: true }))));
    }
    if (f.k === 'pv') {
      if (!validId(f.id)) throw new Error('Invalid order');
      return write(FB.setDoc(FB.doc(db, 'status', f.id), { v: !!f.v, pts: ts, u: ts }, { merge: true }));
    }
    if (f.k === 'cfg') {
      return write(FB.setDoc(FB.doc(db, 'config', 'store'), {
        open: !!f.open, oos: (Array.isArray(f.oos) ? f.oos : []).filter(menuId).slice(0, 200),
        prep: Math.min(180, Math.max(1, Math.floor(Number(f.prep)) || 12)), note: clean(f.note, 120), del: f.del === true, theme: validTheme(f.theme), ts
      }, { merge: true }));
    }
    /* Instant emails. mailq/{id}_{key} is a create-only claim (the rules refuse updates), so when several admin devices are open
       only the first one to claim an email sends it. mail/{id} records what was sent; the scheduled mailer reads it. */
    if (f.k === 'mailclaim' || f.k === 'mailrel' || f.k === 'mail') {
      if (!validId(f.id) || !/^[pcorx]$/.test(f.key)) throw new Error('Invalid mail key');
      const claim = FB.doc(db, 'mailq', `${f.id}_${f.key}`);
      if (f.k === 'mailclaim') {
        // No local-cache shortcut here: wait for the server's verdict (8 s at most, then treat as not claimed).
        const verdict = FB.setDoc(claim, { o: f.id, k: f.key, at: FB.serverTimestamp(), by: admin.uid });
        verdict.catch(() => {});
        return Promise.race([verdict, new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Claim timed out'), { code: 'deadline-exceeded' })), 8000))]);
      }
      if (f.k === 'mailrel') { const b = FB.writeBatch(db); b.delete(claim); return write(b.commit()); }
      return write(FB.setDoc(FB.doc(db, 'mail', f.id), { [f.key]: ts }, { merge: true }));
    }
    if (f.k === 'mailseen') {
      if (!validId(f.id)) throw new Error('Invalid order');
      const snap = await FB.getDocs(FB.query(FB.collection(db, 'mailq'), FB.where('o', '==', f.id)));
      return snap.docs.map((d) => d.data().k);
    }
    if (f.k === 'evst') {
      if (!validEventId(f.id) || !Object.hasOwn(EVENT_STATUS, f.s)) throw new Error('Invalid event status');
      const mv = f.mv ? validMove(f.mv) : null;
      if (f.mv && !mv) throw new Error('Invalid new time');
      const saved = await write(FB.setDoc(FB.doc(db, 'evstatus', f.id), { s: f.s, r: clean(f.r, 80), ts, u: ts, ...(mv ? { mv } : {}) }, { merge: true }));
      if (!mv) pushStatus('event', f.id, f.s, f.r);
      return saved;
    }
    if (f.k === 'pkst') {
      if (!validParkingId(f.id) || !Object.hasOwn(PARK_STATUS, f.s)) throw new Error('Invalid parking status');
      return write(FB.setDoc(FB.doc(db, 'pstatus', f.id), { s: f.s, ts, u: ts }, { merge: true }));
    }
    if (f.k === 'kdst') {
      if (!validKidsId(f.id) || !Object.hasOwn(KIDS_STATUS, f.s)) throw new Error('Invalid play-area status');
      // ps is written when the session starts and pe when it ends, so the parent keeps the total time even after a reload.
      const extra = f.s === 'playing' ? { ps: ts } : f.s === 'done' ? { pe: ts } : {};
      return write(FB.setDoc(FB.doc(db, 'kstatus', f.id), { s: f.s, r: clean(f.r, 80), ts, u: ts, ...extra }, { merge: true }));
    }
    if (f.k === 'perkcfg') {
      // Written whole (no merge) so a half-published document can never leave a feature stuck on.
      return write(FB.setDoc(FB.doc(db, 'config', 'perks'), { park: f.park === true, kids: f.kids === true, ts }));
    }
    if (f.k === 'menu') return editMenu(f.op);
    if (f.k === 'evcfg') {
      // Written whole (no merge) so dates that are no longer busy disappear.
      const busy = {};
      Object.entries(f.busy || {}).filter(([k]) => validDateKey(k)).slice(0, 400).forEach(([k, arr]) => {
        const a = (Array.isArray(arr) ? arr : []).filter((s) => parseSlot(s)).slice(0, 20);
        if (a.length) busy[k] = a;
      });
      return write(FB.setDoc(FB.doc(db, 'config', 'events'), { on: f.on === true, busy, ts }));
    }
    if (f.k === 'clr') return clearBoard(ts);
    if (f.k === 'wipe') return wipeStorefront(ts);
    throw new Error('Unknown action');
  }

  /* ---------- Menu editing (admin): every change rewrites config/menu whole ---------- */
  const wireMenu = (m) => ({
    v: MENU_V, cats: m.cats, items: m.items, hid: m.hid, del: m.del, ov: m.ov, cov: m.cov, dcat: m.dcat, ord: m.ord,
    px: Object.fromEntries(Object.entries(m.px).map(([id, h]) => [id, h.map(([t, p]) => `${t}:${p}`)]))
  });
  const uniqueId = (base, taken) => {
    const b = (slug(base) || 'item').slice(0, 50);
    let id = b;
    for (let n = 2; taken.has(id); n++) id = `${b}-${n}`;
    return id;
  };

  function menuAfter(op) {
    const m = JSON.parse(JSON.stringify(menuDoc));
    const ts = Math.max(now(), menuDoc.ts + 1);
    const o = op || {};
    if (o.op === 'price') {
      const it = ITEMS.get(o.id);
      const price = Math.floor(Number(o.price));
      if (!it || it.retired || !okPrice(price)) throw new Error('Enter a price between 1 and 9999');
      if (price === it.price) return null;
      const h = m.px[o.id] || (BASE_ITEMS.has(o.id) ? [[0, BASE_ITEMS.get(o.id).price]] : []);
      h.push([Math.max(ts, ((h[h.length - 1] || [0])[0]) + 1), price]);
      m.px[o.id] = h.slice(-MENU_MAX.hist);
    } else if (o.op === 'add') {
      const name = clean(o.name, 50);
      const price = Math.floor(Number(o.price));
      const cat = MENU.find((c) => c.id === o.cat);
      if (!name || !cat || !okPrice(price)) throw new Error('Enter a name, category and a price between 1 and 9999');
      if (m.items.length >= MENU_MAX.items) throw new Error('The menu is full');
      const id = uniqueId(name, new Set([...ITEMS.keys()]));
      const it = { id, name, cat: cat.id, diet: DIET_IDS.includes(o.diet) ? o.diet : 'v', icon: cleanIcon(o.icon) };
      const desc = clean(o.desc, 90);
      if (desc) it.desc = desc;
      if (o.best === true) it.best = true;
      m.items.push(it);
      m.px[id] = [[ts, price]];
    } else if (o.op === 'addcat') {
      const name = clean(o.name, 40);
      if (!name) throw new Error('Enter a category name');
      if (m.cats.filter((c) => !m.dcat.includes(c.id)).length >= MENU_MAX.cats || m.cats.length >= MENU_MAX.catDocs) throw new Error('Too many categories');
      const id = uniqueId(name, new Set([...MENU, ...GONE_CATS].map((c) => c.id)));
      m.cats.push({ id, name, icon: cleanIcon(o.icon) || '🍽️', hue: (200 + m.cats.length * 47) % 360, tagline: clean(o.tagline, 60) });
    } else if (o.op === 'hide') {
      if (!ITEMS.has(o.id) || ITEMS.get(o.id).retired) throw new Error('Unknown item');
      const s = new Set(m.hid);
      if (o.hide) s.add(o.id); else s.delete(o.id);
      m.hid = [...s];
    } else if (o.op === 'remove') {
      const it = ITEMS.get(o.id);
      if (!it || it.gone) throw new Error('Unknown item');
      m.del = [...new Set([...m.del, o.id])];
      m.hid = m.hid.filter((id) => id !== o.id);
    } else if (o.op === 'edit') {
      const cur = ITEMS.get(o.id);
      if (!cur || cur.gone) throw new Error('Unknown item');
      const name = clean(o.name ?? cur.name, 50);
      if (!name) throw new Error('Enter a product name');
      const cat = o.cat === undefined ? null : MENU.find((c) => c.id === o.cat);
      if (o.cat !== undefined && !cat) throw new Error('Pick a section for this product');
      const next = {
        name, cat: cat ? cat.id : cur.cat,
        diet: DIET_IDS.includes(o.diet) ? o.diet : cur.diet,
        icon: o.icon === undefined ? (cur.custom ? m.items.find((x) => x.id === o.id).icon : (m.ov[o.id] || {}).icon || '') : cleanIcon(o.icon),
        desc: o.desc === undefined ? cur.desc || '' : clean(o.desc, 90),
        best: o.best === undefined ? cur.best === true : o.best === true
      };
      const mine = m.items.find((x) => x.id === o.id);
      if (mine) {
        Object.assign(mine, { name: next.name, cat: next.cat, diet: next.diet, icon: next.icon });
        if (next.desc) mine.desc = next.desc; else delete mine.desc;
        if (next.best) mine.best = true; else delete mine.best;
      } else {
        const b = BASE_ITEMS.get(o.id);
        const e = {};
        if (next.name !== b.name) e.name = next.name;
        if (next.cat !== b.cat) e.cat = next.cat;
        if (next.diet !== b.diet) e.diet = next.diet;
        if (next.icon) e.icon = next.icon;
        if (next.desc) e.desc = next.desc;
        if (next.best !== b.best) e.best = next.best;
        if (Object.keys(e).length) m.ov[o.id] = e; else delete m.ov[o.id];
      }
    } else if (o.op === 'editcat') {
      const cur = MENU.find((c) => c.id === o.id);
      if (!cur) throw new Error('Unknown section');
      const name = clean(o.name ?? cur.name, 40);
      if (!name) throw new Error('Enter a section name');
      const icon = o.icon === undefined ? cur.icon : cleanIcon(o.icon) || cur.icon;
      const tagline = o.tagline === undefined ? cur.tagline : clean(o.tagline, 60);
      const mine = m.cats.find((c) => c.id === o.id);
      if (mine) Object.assign(mine, { name, icon, tagline });
      else {
        const b = BASE.find((c) => c.id === o.id);
        const e = {};
        if (name !== b.name) e.name = name;
        if (icon !== b.icon) e.icon = icon;
        if (tagline !== b.tagline) e.tagline = tagline;
        if (Object.keys(e).length) m.cov[o.id] = e; else delete m.cov[o.id];
      }
    } else if (o.op === 'delcat') {
      const cur = MENU.find((c) => c.id === o.id);
      if (!cur) throw new Error('Unknown section');
      if (MENU.length < 2) throw new Error('Keep at least one section');
      if (o.moveTo) {
        const to = MENU.find((c) => c.id === o.moveTo && c.id !== o.id);
        if (!to) throw new Error('Pick another section to move the products to');
        cur.all.forEach((it) => {
          const mine = m.items.find((x) => x.id === it.id);
          if (mine) mine.cat = to.id;
          else m.ov[it.id] = { ...(m.ov[it.id] || {}), cat: to.id };
        });
      }
      m.dcat = [...new Set([...m.dcat, o.id])];
      m.ord = m.ord.filter((id) => id !== o.id);
    } else if (o.op === 'restorecat') {
      if (!m.dcat.includes(o.id)) throw new Error('Unknown section');
      m.dcat = m.dcat.filter((id) => id !== o.id);
    } else if (o.op === 'restore') {
      const it = ITEMS.get(o.id);
      if (!it || !m.del.includes(o.id)) throw new Error('Unknown item');
      if (m.dcat.includes(it.cat)) throw new Error('Restore its section first');
      m.del = m.del.filter((id) => id !== o.id);
    } else if (o.op === 'ordcat') {
      const live = new Set(MENU.map((c) => c.id));
      const ids = [...new Set(Array.isArray(o.ids) ? o.ids : [])].filter((id) => live.has(id));
      if (ids.length !== live.size) throw new Error('Unknown section order');
      if (ids.every((id, n) => MENU[n].id === id)) return null;
      m.ord = ids;
    } else throw new Error('Unknown menu change');
    return { ...wireMenu(m), ts };
  }

  async function editMenu(op) {
    const next = menuAfter(op);
    if (!next) return null;
    const prev = { ...wireMenu(menuDoc), ts: menuDoc.ts };
    applyMenu(next);
    store.set('menu', next);
    emit('menu', { ts: next.ts });
    const FB = window.LH_FB;
    try { await write(FB.setDoc(FB.doc(firebase().db, 'config', 'menu'), next)); } catch (e) {
      applyMenu(prev);
      store.set('menu', prev);
      emit('menu', { ts: prev.ts });
      throw e;
    }
    return next;
  }

  function applyMenuDoc(d) {
    const ts = Number(d && d.ts) || 0;
    if (ts < menuDoc.ts) return;
    applyMenu(d);
    store.set('menu', { ...wireMenu(menuDoc), ts });
    emit('menu', { ts });
  }

  /* Moving a booking: the admin writes the new time on evstatus/{id}.mv; every device then applies it to its copy of the booking. */
  function validMove(m) {
    if (!m || typeof m !== 'object') return null;
    const st = Math.floor(Number(m.st));
    const h = Math.floor(Number(m.h));
    if (!validDateKey(m.d) || !(st >= EVENT.OPEN && st <= EVENT.LAST_START && st % EVENT.STEP === 0) || !(h >= EVENT.MIN_H && h <= EVENT.MAX_H) || st + h * 60 > EVENT.CLOSE) return null;
    const out = { d: m.d, st, h };
    const os = Math.floor(Number(m.os));
    const oh = Math.floor(Number(m.oh));
    if (validDateKey(m.od) && os >= 0 && os < 1440 && oh >= 1 && oh <= EVENT.MAX_H) Object.assign(out, { od: m.od, os, oh });
    return out;
  }
  const moveEvent = (e, mv) => ({ ...e, d: mv.d, st: mv.st, h: mv.h, total: eventQuote(mv.h, e.dec).total });

  function applyCfgDoc(d) {
    const clr = Number(d.clr) || 0;
    if (clr > lastClr) { lastClr = clr; emit('clear', { ts: clr }); }
    const wipe = Number(d.wipe) || 0;
    if (wipe > lastWipe) { lastWipe = wipe; emit('wipe', { ts: wipe }); }
    const ts = Number(d.ts) || 0;
    if (d.open === undefined || ts < cfg.ts) return;
    cfg = {
      open: !!d.open, oos: (Array.isArray(d.oos) ? d.oos : []).filter(menuId).slice(0, 200),
      prep: Math.min(180, Math.max(1, Math.floor(Number(d.prep)) || 12)), note: clean(d.note, 120), del: d.del === true, theme: validTheme(d.theme), ts
    };
    store.set('cfg', cfg);
    emit('cfg', cfg);
  }

  function applyEvDoc(d) {
    const ts = Number(d.ts) || 0;
    if (ts < evCfg.ts) return;
    const busy = {}, wire = {};
    if (d.busy && typeof d.busy === 'object') {
      Object.keys(d.busy).filter(validDateKey).slice(0, 400).forEach((k) => {
        const strs = (Array.isArray(d.busy[k]) ? d.busy[k] : []).filter((s) => parseSlot(s)).slice(0, 20);
        if (strs.length) { wire[k] = strs; busy[k] = strs.map(parseSlot); }
      });
    }
    evCfg = { on: d.on === true, busy, ts };
    store.set('evcfg', { on: evCfg.on, busy: wire, ts });
    emit('evcfg', evCfg);
  }

  // config/perks: the two free-amenity switches. Missing or older documents read as off.
  let perksCfg = { park: false, kids: false, ts: 0 };
  function applyPerksDoc(d) {
    const ts = Number(d.ts) || 0;
    if (ts < perksCfg.ts) return;
    perksCfg = { park: d.park === true, kids: d.kids === true, ts };
    store.set('pkcfg', perksCfg);
    emit('pkcfg', perksCfg);
  }

  function emitPkStatus(id, d) {
    if (typeof d.s === 'string' && Object.hasOwn(PARK_STATUS, d.s)) emit('pkstatus', { id, s: d.s, ts: Number(d.ts) || 0 });
  }
  function emitKdStatus(id, d) {
    if (typeof d.s === 'string' && Object.hasOwn(KIDS_STATUS, d.s)) {
      const ps = Number(d.ps) || 0, pe = Number(d.pe) || 0;
      emit('kdstatus', { id, s: d.s, r: clean(d.r, 80), ts: Number(d.ts) || 0, ps, pe: pe >= ps ? pe : 0 });
    }
  }

  function emitEvStatus(id, d) {
    if (typeof d.s === 'string' && Object.hasOwn(EVENT_STATUS, d.s)) emit('evstatus', { id, s: d.s, r: clean(d.r, 80), ts: Number(d.ts) || 0, mv: validMove(d.mv) });
  }

  const lastStatus = new Map();
  function emitStatus(id, d) {
    if (typeof d.s === 'string' && Object.hasOwn(STATUS, d.s)) {
      finalStatus.set(id, d.s === 'completed' || d.s === 'rejected');
      // Rider location updates rewrite the same document; only announce real status changes.
      const key = `${d.s}|${Number(d.ts) || 0}|${d.r || ''}`;
      if (lastStatus.get(id) !== key) {
        lastStatus.set(id, key);
        emit('status', { id, s: d.s, r: clean(d.r, 80), ts: Number(d.ts) || 0, how: d.s === 'completed' && (d.how === 'otp' || d.how === 'manual') ? d.how : '' });
      }
    }
    if (typeof d.v === 'boolean') emit('pay', { id, v: d.v, ts: Number(d.pts) || 0 });
    if (validPoint(d.lat, d.lng)) emit('loc', { id, lat: d.lat, lng: d.lng, acc: Number(d.acc) || 0, lts: Number(d.lts) || 0 });
  }

  /* ---------- Streams ---------- */
  const streams = {};
  const wakers = [];
  let menuResolve;
  const historyLoaders = new Map();
  function loadHistory(group = 'all') {
    const groups = group === 'all' ? [...historyLoaders.keys()] : [group];
    groups.forEach((g) => {
      const m = historyLoaders.get(g);
      if (!m) return;
      m.forEach((entry, key) => entry.once(key, entry.fn));
    });
  }
  const menuReady = new Promise((r) => { menuResolve = r; });
  function connect(name) {
    if (streams[name]) return;
    streams[name] = true;
    const live = {};
    const mark = (k, v) => {
      live[k] = v;
      const all = Object.values(live).every(Boolean);
      const why = all ? '' : `waiting for ${Object.keys(live).filter((x) => !live[x]).join(', ')}${lastErr ? ` · ${lastErr}` : ''}`;
      if (relayState[name] !== all || connWhy[name] !== why) { relayState[name] = all; connWhy[name] = why; emitRelay(); }
    };
    let lastErr = '';
    const MD = { includeMetadataChanges: true };
    let delay = 1000, timer = null, offs = [];
    const backfilled = new Set();
    const once = (key, fn) => {
      if (backfilled.has(key)) return;
      backfilled.add(key);
      Promise.resolve().then(fn).catch((e) => console.warn(`LH ${key} backfill`, e && e.code ? e.code : e));
    };
    const queueHistory = (group, key, fn) => {
      if (!historyLoaders.has(group)) historyLoaders.set(group, new Map());
      if (!historyLoaders.get(group).has(key)) historyLoaders.get(group).set(key, { once, fn });
    };
    const reattach = () => { timer = null; offs.splice(0).forEach((f) => { try { f(); } catch (x) { /* already closed */ } }); attach(); };
    // Listener errors (rules, network, sign-in not ready) are retried with backoff instead of staying down until a reload.
    const retry = (k, e) => {
      lastErr = `${k}: ${e && e.code ? e.code : (e && e.message) || 'error'}`;
      mark(k, false);
      console.warn(`LH ${name} stream`, e && e.code ? e.code : e);
      if (name === 'feedback') emit('fbsync', { ok: false, code: e && e.code ? e.code : 'error' });
      if (name === 'events') emit('evsync', { ok: false, code: e && e.code ? e.code : 'error' });
      if (name === 'tokens') emit('tksync', { ok: false, code: e && e.code ? e.code : 'error' });
      if (timer) return;
      timer = setTimeout(reattach, delay);
      delay = Math.min(delay * 2, 30000);
    };
    // A waiting retry is not left to its backoff once the device is back.
    wakers.push(() => { if (timer) { clearTimeout(timer); delay = 1000; reattach(); } });
    const synced = (k, snap) => { const ok = !snap.metadata.fromCache; mark(k, ok); if (ok) delay = 1000; };
    // Live listeners keep only the newest page. Older records are backfilled once so history, analytics and reports never stop at the listener cap.
    async function backfillOlder(col, field, afterDoc, apply) {
      const FB = window.LH_FB;
      let cursor = afterDoc;
      for (;;) {
        const snap = await FB.getDocs(FB.query(FB.collection(firebase().db, col), FB.orderBy(field, 'desc'), FB.startAfter(cursor), FB.limit(500)));
        if (snap.empty) return;
        snap.docs.forEach(apply);
        cursor = snap.docs[snap.docs.length - 1];
        if (snap.size < 500) return;
      }
    }
    async function backfillWhere(col, field, op, value, apply) {
      const FB = window.LH_FB;
      let cursor = null;
      for (;;) {
        const parts = [FB.collection(firebase().db, col), FB.where(field, op, value), FB.orderBy(field, 'desc')];
        if (cursor) parts.push(FB.startAfter(cursor));
        parts.push(FB.limit(500));
        const snap = await FB.getDocs(FB.query(...parts));
        if (snap.empty) return;
        snap.docs.forEach(apply);
        cursor = snap.docs[snap.docs.length - 1];
        if (snap.size < 500) return;
      }
    }
    async function attach() {
      try {
        const FB = window.LH_FB;
        // Orders, bookings and ratings are read against the menu, so wait (briefly) for the owner's menu changes first.
        if (name !== 'ops') await Promise.race([menuReady, new Promise((r) => setTimeout(r, 4000))]);
        if (name === 'ops') {
          mark('cfg', false); mark('ev', false); mark('pk', false); mark('menu', false);
          offs.push(FB.onSnapshot(FB.doc(firebase().db, 'config', 'menu'), MD, (snap) => {
            synced('menu', snap);
            if (snap.exists()) applyMenuDoc(snap.data());
            menuResolve();
          }, (e) => retry('menu', e)));
          offs.push(FB.onSnapshot(FB.doc(firebase().db, 'config', 'store'), MD, (snap) => {
            synced('cfg', snap);
            if (snap.exists()) applyCfgDoc(snap.data());
          }, (e) => retry('cfg', e)));
          offs.push(FB.onSnapshot(FB.doc(firebase().db, 'config', 'biz'), MD, (snap) => {
            if (snap.exists()) applyBizDoc(snap.data());
          }, () => {}));
          offs.push(FB.onSnapshot(FB.doc(firebase().db, 'config', 'events'), MD, (snap) => {
            synced('ev', snap);
            if (snap.exists()) applyEvDoc(snap.data());
          }, (e) => retry('ev', e)));
          offs.push(FB.onSnapshot(FB.doc(firebase().db, 'config', 'perks'), MD, (snap) => {
            synced('pk', snap);
            if (snap.exists()) applyPerksDoc(snap.data());
          }, (e) => retry('pk', e)));
          return;
        }
        if (name === 'events') {
          if (!(await adminUser())) throw new Error('Console is locked');
          const { db } = firebase();
          mark('events', false); mark('evs', false);
          offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'events'), FB.orderBy('at', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('events', snap);
            if (!snap.metadata.fromCache) emit('evsync', { ok: true });
            snap.docChanges().forEach((ch) => {
              if (ch.type === 'removed') return;
              const e = fromEventDoc({ ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id });
              if (e) emit('event', e);
            });
            if (snap.size) queueHistory('events', 'events', () => backfillOlder('events', 'at', snap.docs[snap.docs.length - 1], (doc) => {
              const e = fromEventDoc({ ...doc.data({ serverTimestamps: 'estimate' }), id: doc.id });
              if (e) emit('event', e);
            }));
          }, (e) => retry('events', e)));
          offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'evstatus'), FB.orderBy('u', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('evs', snap);
            snap.docChanges().forEach((ch) => { if (ch.type !== 'removed') emitEvStatus(ch.doc.id, ch.doc.data()); });
            if (snap.size) queueHistory('events', 'evstatus', () => backfillOlder('evstatus', 'u', snap.docs[snap.docs.length - 1], (doc) => emitEvStatus(doc.id, doc.data())));
          }, (e) => retry('evs', e)));
          return;
        }
        if (name === 'tokens') {
          if (!(await adminUser())) throw new Error('Console is locked');
          const { db } = firebase();
          mark('parking', false); mark('pstatus', false); mark('kids', false); mark('kstatus', false);
          offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'parking'), FB.orderBy('at', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('parking', snap);
            if (!snap.metadata.fromCache) emit('tksync', { ok: true });
            snap.docChanges().forEach((ch) => {
              if (ch.type === 'removed') return;
              const p = fromParkingDoc({ ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id });
              if (p) emit('parking', p);
            });
            if (snap.size) queueHistory('tokens', 'parking', () => backfillOlder('parking', 'at', snap.docs[snap.docs.length - 1], (doc) => {
              const p = fromParkingDoc({ ...doc.data({ serverTimestamps: 'estimate' }), id: doc.id });
              if (p) emit('parking', p);
            }));
          }, (e) => retry('parking', e)));
          offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'pstatus'), FB.orderBy('u', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('pstatus', snap);
            snap.docChanges().forEach((ch) => { if (ch.type !== 'removed') emitPkStatus(ch.doc.id, ch.doc.data()); });
            if (snap.size) queueHistory('tokens', 'pstatus', () => backfillOlder('pstatus', 'u', snap.docs[snap.docs.length - 1], (doc) => emitPkStatus(doc.id, doc.data())));
          }, (e) => retry('pstatus', e)));
          offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'kids'), FB.orderBy('at', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('kids', snap);
            if (!snap.metadata.fromCache) emit('tksync', { ok: true });
            snap.docChanges().forEach((ch) => {
              if (ch.type === 'removed') return;
              const k = fromKidsDoc({ ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id });
              if (k) emit('kids', k);
            });
            if (snap.size) queueHistory('tokens', 'kids', () => backfillOlder('kids', 'at', snap.docs[snap.docs.length - 1], (doc) => {
              const k = fromKidsDoc({ ...doc.data({ serverTimestamps: 'estimate' }), id: doc.id });
              if (k) emit('kids', k);
            }));
          }, (e) => retry('kids', e)));
          offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'kstatus'), FB.orderBy('u', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('kstatus', snap);
            snap.docChanges().forEach((ch) => { if (ch.type !== 'removed') emitKdStatus(ch.doc.id, ch.doc.data()); });
            if (snap.size) queueHistory('tokens', 'kstatus', () => backfillOlder('kstatus', 'u', snap.docs[snap.docs.length - 1], (doc) => emitKdStatus(doc.id, doc.data())));
          }, (e) => retry('kstatus', e)));
          return;
        }
        if (name === 'feedback') {
          if (!(await adminUser())) throw new Error('Console is locked');
          mark('fb', false);
          offs.push(FB.onSnapshot(FB.query(FB.collection(firebase().db, 'feedback'), FB.orderBy('at', 'desc'), FB.limit(60)), MD, (snap) => {
            synced('fb', snap);
            if (!snap.metadata.fromCache) emit('fbsync', { ok: true });
            snap.docChanges().forEach((ch) => {
              if (ch.type === 'removed') return;
              const f = fromFeedbackDoc({ ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id });
              if (f) emit('feedback', f);
            });
            if (snap.size) queueHistory('feedback', 'feedback', () => backfillOlder('feedback', 'at', snap.docs[snap.docs.length - 1], (doc) => {
              const f = fromFeedbackDoc({ ...doc.data({ serverTimestamps: 'estimate' }), id: doc.id });
              if (f) emit('feedback', f);
            }));
          }, (e) => retry('fb', e)));
          return;
        }
        if (!(await adminUser())) throw new Error('Console is locked');
        const { db } = firebase();
        mark('orders', false); mark('status', false);
        offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'orders'), FB.orderBy('at', 'desc'), FB.limit(150)), MD, (snap) => {
          synced('orders', snap);
          snap.docChanges().forEach((ch) => {
            if (ch.type !== 'added') return;
            const o = fromDoc({ ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id });
            if (o) emit('order', o);
          });
          if (snap.size) queueHistory('orders', 'orders', () => backfillOlder('orders', 'at', snap.docs[snap.docs.length - 1], (doc) => {
            const o = fromDoc({ ...doc.data({ serverTimestamps: 'estimate' }), id: doc.id });
            if (o) emit('order', o);
          }));
        }, (e) => retry('orders', e)));
        offs.push(FB.onSnapshot(FB.query(FB.collection(db, 'status'), FB.where('u', '>', now() - 3 * 86400000), FB.orderBy('u', 'desc'), FB.limit(300)), MD, (snap) => {
          synced('status', snap);
          snap.docChanges().forEach((ch) => { if (ch.type !== 'removed') emitStatus(ch.doc.id, ch.doc.data()); });
          queueHistory('orders', 'statuses', () => backfillWhere('status', 'u', '<=', now() - 3 * 86400000, (doc) => emitStatus(doc.id, doc.data())));
        }, (e) => retry('status', e)));
      } catch (e) { retry(name === 'ops' ? 'cfg' : name === 'feedback' ? 'fb' : name === 'events' ? 'events' : 'orders', e); }
    }
    attach();
  }

  /* Customers follow the status of their own orders by id (readable by id only, never listable). */
  function makeWatcher(col, valid, emitDoc) {
    const watchers = new Map();
    return (ids) => {
      const wanted = new Set((ids || []).filter(valid).slice(0, 20));
      watchers.forEach((off, id) => { if (!wanted.has(id)) { off(); watchers.delete(id); } });
      wanted.forEach((id) => {
        if (watchers.has(id)) return;
        watchers.set(id, () => {});
        ensureUser().then(() => {
          if (!watchers.has(id)) return;
          const FB = window.LH_FB;
          watchers.set(id, FB.onSnapshot(FB.doc(firebase().db, col, id), (snap) => { if (snap.exists()) emitDoc(id, snap.data()); }, () => {}));
        }).catch(() => watchers.delete(id));
      });
    };
  }
  const watch = makeWatcher('status', validId, emitStatus);
  const watchEv = makeWatcher('evstatus', validEventId, emitEvStatus);
  const watchPk = makeWatcher('pstatus', validParkingId, emitPkStatus);
  const watchKd = makeWatcher('kstatus', validKidsId, emitKdStatus);

  let flushing = null;
  function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      try {
        const FB = window.LH_FB;
        const { db } = firebase();
        await FB.disableNetwork(db);
        await FB.enableNetwork(db);
      } catch (e) { /* not connected yet */ }
      wakers.forEach((w) => w());
      emitRelay();
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /* A phone that slept or a tab left in the background can hold a dead socket for a long time before the SDK notices;
     reconnecting as soon as the app is looked at again makes missed orders and status changes arrive at once. */
  const WAKE_AFTER = 10000;
  let hiddenAt = 0;
  function onVisibility() {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt >= WAKE_AFTER && Object.keys(streams).length) flush();
    hiddenAt = 0;
  }

  function init(app) {
    prefix = `lh.${app}.`;
    // Saved copies are re-validated and cannot carry a timestamp from the future, which would freeze the live settings.
    const saved = (k) => { const v = store.get(k, null); return v && typeof v === 'object' && !Array.isArray(v) ? { ...v, ts: Math.min(Number(v.ts) || 0, Date.now() + 864e5) } : null; };
    const sc = saved('cfg');
    if (sc) applyCfgDoc(sc);
    const mc = saved('menu');
    if (mc && typeof mc === 'object') applyMenu(mc);
    const ec = saved('evcfg');
    if (ec) applyEvDoc(ec);
    const pc = saved('pkcfg');
    if (pc) applyPerksDoc(pc);
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', (e) => { if (e.persisted && Object.keys(streams).length) flush(); });
  }

  /* ---------- Coupons: managed here by the owner, checked and redeemed by the relay Worker (see worker/coupons.js) ---------- */
  const COUPON_RE = /^[A-Z0-9]{4,16}$/;
  const COUPON_TYPES = { pct: 'Percent off', flat: 'Flat amount off', ship: 'Free delivery', bxgy: 'Buy X get Y free' };
  const couponLabel = (c) => {
    const nm = (s) => { const i = String(s || '').lastIndexOf(':'); const it = ITEMS.get(String(s).slice(0, i)); return [it ? it.name : 'item', Number(String(s).slice(i + 1)) || 1]; };
    let t = '';
    if (c.t === 'pct') t = `${c.v}% off${c.cap ? ` (up to ${fmt(c.cap)})` : ''}`;
    else if (c.t === 'flat') t = `${fmt(c.v)} off`;
    else if (c.t === 'ship') t = 'Free delivery';
    else if (c.t === 'bxgy') { const [bn, bq] = nm(c.buy), [gn, gq] = nm(c.get); t = `Buy ${bq} ${bn}, get ${gq} ${gn} free`; }
    return `${t}${c.min ? ` on orders of ${fmt(c.min)} or more` : ''}`;
  };
  function cleanCoupon(f) {
    const code = String(f.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!COUPON_RE.test(code)) throw new Error('The code needs 4 to 16 letters or digits');
    const t = Object.hasOwn(COUPON_TYPES, f.t) ? f.t : 'pct';
    const int = (v, max) => Math.min(max, Math.max(0, Math.floor(Number(v)) || 0));
    const c = { t, v: 0, cap: 0, min: int(f.min, 100000), buy: '', get: '', from: int(f.from, 4e12), to: int(f.to, 4e12), lim: int(f.lim, 1e6), pp: int(f.pp, 1000),
      ch: t === 'ship' ? 'on' : ['on', 'ctr', 'both'].includes(f.ch) ? f.ch : 'both', svc: (Array.isArray(f.svc) ? f.svc : []).filter((s) => ['dine', 'take', 'deliver'].includes(s)),
      first: f.first === true, pub: f.pub === true, on: f.on !== false };
    if (t === 'pct') { c.v = int(f.v, 100); c.cap = int(f.cap, 100000); if (c.v < 1) throw new Error('Enter a percentage between 1 and 100'); }
    if (t === 'flat') { c.v = int(f.v, 100000); if (c.v < 1) throw new Error('Enter the amount off in rupees'); }
    if (t === 'bxgy') {
      const part = (id, q) => (ITEMS.has(id) ? `${id}:${Math.min(25, Math.max(1, Math.floor(Number(q)) || 1))}` : '');
      c.buy = part(f.buyId, f.buyQ); c.get = part(f.getId, f.getQ);
      if (!c.buy || !c.get) throw new Error('Choose the item to buy and the free item');
    }
    if (t === 'ship') c.svc = ['deliver'];
    if (c.from && c.to && c.to < c.from) throw new Error('The end date is before the start date');
    c.lbl = clean(f.lbl, 120) || couponLabel(c);
    return { code, c };
  }
  async function relayJson(path, body, asAdmin) {
    const url = pushCfg().url;
    if (!url) return { ok: false, reason: 'Not connected to the relay' };
    try {
      const user = asAdmin ? await adminUser() : await ensureUser();
      if (!user) return { ok: false, reason: 'Not signed in' };
      const res = await fetch(`${url}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      return { ...data, ok: res.ok && data.ok !== false, status: res.status, reason: data.reason || data.error || (res.ok ? '' : `Could not reach the coupon service (${res.status})`) };
    } catch (e) { return { ok: false, reason: 'No connection. Coupons need the internet.' }; }
  }
  const withDeadline = (p, ms = 15000) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Timed out. Check the connection and try again.'), { code: 'deadline-exceeded' })), ms))]);
  const denied = (e) => (e && e.code === 'permission-denied' ? new Error('Only the owner account can change coupons.') : e);
  async function listCoupons() {
    if (!(await adminUser())) throw new Error('Console is locked');
    const FB = window.LH_FB;
    const snap = await withDeadline(FB.getDocs(FB.collection(firebase().db, 'coupons')));
    return snap.docs.map((d) => ({ ...d.data(), code: d.id })).sort((a, b) => (b.u || 0) - (a.u || 0));
  }
  async function saveCoupon(f) {
    const admin = await adminUser();
    if (!admin) throw new Error('Console is locked');
    const { code, c } = cleanCoupon(f);
    const FB = window.LH_FB;
    const { db } = firebase();
    const doc = { ...c, by: admin.uid, u: now() };
    const batch = FB.writeBatch(db);
    batch.set(FB.doc(db, 'coupons', code), doc, { merge: true });
    const pub = FB.doc(db, 'couponsPublic', code);
    if (c.pub && c.on && c.ch !== 'ctr') batch.set(pub, { lbl: c.lbl, to: c.to, from: c.from, min: c.min, on: true, ch: c.ch, u: doc.u });
    else batch.delete(pub);
    try { await withDeadline(batch.commit()); } catch (e) { throw denied(e); }
    return { code, ...doc };
  }
  async function deleteCoupon(code) {
    if (!(await adminUser())) throw new Error('Console is locked');
    const FB = window.LH_FB;
    const { db } = firebase();
    const batch = FB.writeBatch(db);
    batch.delete(FB.doc(db, 'coupons', code)); batch.delete(FB.doc(db, 'couponsPublic', code));
    try { await withDeadline(batch.commit()); } catch (e) { throw denied(e); }
  }
  // Counter: what a code gives on this bill (nothing is reserved), then the reservation made while charging.
  const couponCheck = (d) => relayJson('/coupon/check', { cp: d.cp, it: d.it, svc: d.svc, p: d.p, ch: 'ctr' }, true);
  const couponClaim = (d) => relayJson('/coupon/claim', { cp: d.cp, id: d.id, it: d.it, svc: d.svc, p: d.p }, true);
  const couponRelease = (id) => relayJson('/coupon/release', { id }, true);

  window.LH = {
    UPI, MENU, ITEMS, HIDDEN, GONE_CATS, menuAfter, STATUS, NEXT, nextFor, statusLabel, CANCEL, cancelLeft, cancelOrder, priceAt, unit, applyMenu, getMenuDoc: () => menuDoc, validMove, moveEvent,
    SHOP, DELIVERY_KM, FREE_KM, MID_KM, RATE_MID, RATE_FAR, deliveryFee, deliveryStats, distKm, fromShopKm, inRange, validPoint, etaMin,
    fmt, esc, clean, slug, randomString, newOrderId, validId, validOtp, newOtp, priceLines, validateOrder, validateFeedback,
    EVENT, EVENT_TYPES, EVENT_TYPE, EVENT_STATUS, EVENT_NEXT, eventQuote, newEventId, validEventId, validateEvent, inEventWindow,
    dateKey, parseDateKey, validDateKey, clock, eventRange, slotStr, parseSlot, slotsClash,
    PARK_STATUS, PARK_NEXT, KIDS_STATUS, KIDS_NEXT, KIDS_MAX, newParkingId, validParkingId, validateParking,
    newKidsId, validKidsId, validateKids, playMs, durStr,
    store, now, on, emit, init, connect, loadHistory, watch, watchEv, watchPk, watchKd, flush,
    pushSupported, pushPermission, pushAllow, pushEnable, pushDisable, pushTest, pushCheck, pushLastSeen, pushWhy: () => relayWhy,
    publishOrder, publishCounterOrder, publishBiz, publishFeedback, publishEvent, publishParking, publishKids, publishAdmin, admin: adminAuth,
    PAY_MODES, counterTotals, fyOf, billNo, getBiz: () => biz,
    COUPON_TYPES, couponLabel, cleanCoupon, listCoupons, saveCoupon, deleteCoupon, couponCheck, couponClaim, couponRelease,
    THEMES, validTheme, applyTheme,
    getCfg: () => cfg,
    getEvCfg: () => evCfg,
    getPerksCfg: () => perksCfg,
    getRelay: () => ({ ...relayState, queued: inflight, why: { ...connWhy } })
  };
})();
