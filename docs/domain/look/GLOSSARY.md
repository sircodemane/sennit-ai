# Look

How Sennit is drawn: its themes, accent colours, design tokens and type, and the visual treatment of the regions the interface area defines. What a region is or does belongs to interface.

## Appearance

**Theme**: The light or dark mode the page is drawn in, chosen as System, Light or Dark. System follows the computer's own setting.
_Avoid_: mode, skin, colour scheme

**Accent**: The one colour a person picks to mark the main action, the selected session and chosen options. There are three: Lagoon (the default), Iris and Marigold.
_Avoid_: highlight colour, brand colour, primary colour

**Design tokens**: The named set of colours, sizes, corners and spacing that everything is drawn from, with one set per theme and accent. Changing a theme or accent swaps the set; nothing else changes.
_Avoid_: variables, style constants, palette

**Tone**: A slightly different shade of grey or blue-grey that tells one area from another instead of a border, such as the side regions against the conversation. Cards and tinted panels sit on a side region's tone in a lighter or darker one.
_Avoid_: background colour, divider

**Signal colour**: A colour that carries meaning and appears nowhere for decoration: the accent for the main action and chosen options, the Needs you colour for what needs the person, and the green and amber used for allowed and warning.
_Avoid_: status colour, semantic colour

**Needs you colour**: The pink-red that means something is waiting on the person (badges, dots, the bar on an open card, Denied) and nothing else.
_Avoid_: alert red, error colour

**Status dot**: The small mark before a session's title whose shape and fill say its state: filled, ringed, dashed or small, so the state never rests on colour alone.
_Avoid_: indicator, light, badge

**Contrast pair**: A text colour on the background it is drawn on. Every pair, in both themes and all three accents, is held to the WCAG AA contrast level.
_Avoid_: legibility check

## Type and shape

**Typography**: Hanken Grotesk for everything and JetBrains Mono for code, tool names, tool arguments and branch names, both shipped with Sennit. Weight and size, not colour, carry the hierarchy, and labels are in sentence case.
_Avoid_: fonts, text style

**Syntax palette**: The muted colours of highlighted code, one set per theme, derived from the design tokens. It never uses the Needs you colour.
_Avoid_: code theme, highlight theme

**Roomy**: The spacing rule behind the look: generous padding, a readable conversation column and body text sized to be comfortable, in the user's words "spacious, not claustrophobic". It is the only density Sennit has.
_Avoid_: compact, cozy

**Corner**: The rounding of a shape's edge, the same for each kind of shape: rows and buttons, chips, and cards, message bubbles and the message box. Nothing is a pill except the round number badges.
_Avoid_: radius, pill shape

**Focus ring**: The outline drawn around an interactive element when it is reached by keyboard. It is the accent, except where the accent is too light to be seen, where it is the accent's darker text form.
_Avoid_: focus outline, highlight

**Calm**: The look's central idea: mostly grey, the accent and Needs you colour used sparingly and one thing moving, the spinner on the activity line, which stops when the person has asked for reduced motion.
_Avoid_: minimal, quiet mode

**Logo**: Three strands braided, two curves crossing over a straight middle line, one in the accent and the other two in grey. It sits beside the name "Sennit" at the top of the session list and is the page's favicon.
_Avoid_: icon, mark
