# EchoRecall splits the text at Markup and joins the audio itself

Markup such as `[pause 1s]` or `[slow]…[/slow]` is not understood by the models or by the OpenAI-compatible speech endpoint the Gateway uses; sent as text, it is read aloud. EchoRecall therefore splits the text at the Markup, requests each part through the Gateway, and joins the parts with silence, so Markup works with every model and every Generate request still goes through the Gateway. The price is several speech requests per Queue item and an audio encoder of our own.

## Considered Options

- **Call VoiceStudio's native `POST /generate`**, which already does this: rejected because it works only with VoiceStudio and bypasses the Gateway, leaving a second provider path to maintain.
- **Ask upstream to handle Markup on `/v1/audio/speech`**: rejected because it depends on upstream and helps only VoiceStudio models.
