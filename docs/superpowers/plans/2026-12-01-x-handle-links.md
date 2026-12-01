# X handle hyperlinks

**Goal:** Every displayed known X identity opens its X profile, retaining gold styling.

**Design:** Shared handle renderers create validated `https://x.com/username` anchors with safe new-tab attributes. Existing profile anchors remain single anchors. Creator directory cards and creator search results expose separate creator-page and X-profile links, avoiding nested anchors. Editable fields, native prompts and serialized data remain plain text; signing payloads remain byte-for-byte unchanged.

- [x] Establish a failing rendered regression for currently unlinked handles.
- [x] Implement shared links and separate surrounding card/search actions.
- [x] Verify destinations, keyboard behavior, focus, refresh, mobile layout and exact consent text across existing UI fixtures.
- [x] Update the UI consistency skill, review, commit and deploy the verified change.

Validation: 27 focused browser checks and 24 desktop/mobile navigation smoke checks passed, including native Tab/Enter, X popup opening and separate creator navigation. Security gate passed; production build, CSS/source budgets and skill validation passed. Review resolved the search listbox accessibility issue by using a normal search field, semantic results list, native links and live shortcut announcements. CCE is unavailable.
