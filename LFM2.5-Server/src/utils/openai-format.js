export function buildChunk(id, model, created, delta, finishReason = null) {
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{
      index: 0,
      delta,
      finish_reason: finishReason,
    }],
  };
}

export function buildCompletion(id, model, created, content, extras = {}) {
  return {
    id,
    object: 'chat.completion',
    created,
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content,
        ...(extras.reasoning ? { reasoning_content: extras.reasoning } : {}),
      },
      finish_reason: 'stop',
    }],
    usage: {
      prompt_tokens: extras.prompt_tokens || 0,
      completion_tokens: extras.completion_tokens || 0,
      total_tokens: (extras.prompt_tokens || 0) + (extras.completion_tokens || 0),
    },
  };
}
