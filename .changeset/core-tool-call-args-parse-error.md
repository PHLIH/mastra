---
'@mastra/core': patch
---

Fixed a tool call whose arguments are not valid JSON so the error the model sees names the parse failure and says the arguments it was shown are a placeholder, instead of only reporting that the JSON could not be parsed. See #32385.
