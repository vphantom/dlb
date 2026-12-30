---
description: Formalize from a brainstorm to a specification
argument-hint: "<from> <to> [aspect/section...]"
---
We're going to carefully distill ${1:-our brainstorm} ${@:3} into ${2:-our specification}.  Let's make a plan first, then the edits.  I'd like your initial proposal for classifying the settled parts of our brainstorm into:

- keep (design decisions)
- merge (and with what)
- move (belongs with another concept)
- drop (redundant, commentary or already covered in the spec)

Then I'll correct what may be wrong, and you can edit.

Note that my goal is not to lose any design decisions, except what would be self-evident during development.  I want no rejected ideas in the spec, so it focuses on the goals without distraction.  We can leave traces of those rejections in the brainstorm if there's any risk that they may be revisited during the rest of the brainstorm or development itself.
