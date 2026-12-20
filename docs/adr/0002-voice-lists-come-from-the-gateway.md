# The voices of a Model are listed in the Gateway's config

Each Model has its own Voices, but neither the OpenAI-compatible speech API nor LiteLLM has a way to ask for them. EchoRecall therefore reads them from `model_info.voices`, a list kept by hand in the LiteLLM config next to the Model itself. A Gateway that gives no list still works: EchoRecall then offers the OpenAI voice names, and any voice id can be typed in. The price is that a new Voice has to be added to the config by hand, and LiteLLM restarted.

## Considered Options

- **Ask VoiceStudio for its voices**: rejected because it returns the same list for every engine, so it is right only for OmniVoice, and because it bypasses the Gateway or needs a route of its own through it.
- **Keep the lists in EchoRecall**: rejected because every Model would then have to be maintained in two places, and in every EchoRecall installation.
