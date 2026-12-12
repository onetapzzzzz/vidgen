const form = document.querySelector("#generationForm");
const promptInput = document.querySelector("#prompt");
const enhanceButton = document.querySelector("#enhanceButton");
const modelSelect = document.querySelector("#model");
const ratioSelect = document.querySelector("#ratio");
const durationSelect = document.querySelector("#duration");
const resolutionSelect = document.querySelector("#resolution");
const generateButton = document.querySelector(".generate-button");
const statusBadge = document.querySelector("#statusBadge");
const placeholder = document.querySelector("#placeholder");
const loader = document.querySelector("#loader");
const progressText = document.querySelector("#progressText");
const resultVideo = document.querySelector("#resultVideo");
const currentPrompt = document.querySelector("#currentPrompt");
const resetButton = document.querySelector("#resetButton");

let progressTimer;
let pollingTimer;
let availableModels = [];
const preferredModel = "kwaivgi/kling-video-o1";

function setStatus(text, state) {
  statusBadge.textContent = text;
  statusBadge.className = `status-badge ${state}`;
}

function showGenerating(prompt) {
  clearInterval(progressTimer);
  clearTimeout(pollingTimer);
  let progress = 0;

  currentPrompt.textContent = prompt;
  placeholder.classList.add("hidden");
  resultVideo.classList.add("hidden");
  loader.classList.remove("hidden");
  generateButton.disabled = true;
  setStatus("генерация", "active");
  progressText.textContent = "0%";

  progressTimer = setInterval(() => {
    progress = Math.min(progress + Math.floor(Math.random() * 7) + 2, 96);
    progressText.textContent = `${progress}%`;
  }, 1600);
}

function showResult(videoUrl) {
  clearInterval(progressTimer);
  progressText.textContent = "100%";

  setTimeout(() => {
    loader.classList.add("hidden");
    resultVideo.src = videoUrl;
    resultVideo.classList.remove("hidden");
    resultVideo.play().catch(() => {});
    generateButton.disabled = false;
    setStatus("готово", "done");
  }, 420);
}

async function generateVideo(prompt, options) {
  const response = await fetch("/api/generate-video", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, ...options }),
  });
  const data = await response.json();

  if (!response.ok) {
    throw new Error(getErrorMessage(data, "Не удалось создать задачу генерации"));
  }

  return data;
}

async function enhancePrompt(prompt) {
  const response = await fetch("/api/enhance-prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  const data = await response.json();

  if (!response.ok) {
    throw new Error(getErrorMessage(data, "Не удалось улучшить промпт"));
  }

  return data.prompt;
}

async function pollVideo(jobId) {
  const response = await fetch(`/api/videos/${encodeURIComponent(jobId)}`);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(getErrorMessage(data, "Не удалось получить статус генерации"));
  }

  if (data.status === "completed") {
    showResult(data.local_content_url || `/api/videos/${encodeURIComponent(jobId)}/content`);
    return;
  }

  if (data.status === "failed" || data.status === "cancelled") {
    throw new Error(getErrorMessage(data, `Генерация завершилась со статусом ${data.status}`));
  }

  pollingTimer = setTimeout(() => {
    pollVideo(jobId).catch(showError);
  }, 5000);
}

async function pollVideoByUrl(pollingUrl) {
  const response = await fetch("/api/video-status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ polling_url: pollingUrl }),
  });
  const data = await response.json();

  if (!response.ok) {
    throw new Error(getErrorMessage(data, "Не удалось получить статус генерации"));
  }

  if (data.status === "completed") {
    showResult(data.local_content_url);
    return;
  }

  if (data.status === "failed" || data.status === "cancelled") {
    throw new Error(getErrorMessage(data, `Генерация завершилась со статусом ${data.status}`));
  }

  pollingTimer = setTimeout(() => {
    pollVideoByUrl(pollingUrl).catch(showError);
  }, 5000);
}

function showError(error) {
  clearInterval(progressTimer);
  clearTimeout(pollingTimer);
  loader.classList.add("hidden");
  placeholder.classList.remove("hidden");
  generateButton.disabled = false;
  setStatus("ошибка", "idle");
  currentPrompt.textContent = error.message || "Не удалось запустить генерацию.";
  console.error(error);
}

function getErrorMessage(data, fallback) {
  if (!data) {
    return fallback;
  }

  if (typeof data.error === "string") {
    return data.error;
  }

  if (data.error?.message) {
    return data.error.message;
  }

  if (data.message) {
    return data.message;
  }

  if (data.error) {
    return JSON.stringify(data.error);
  }

  return fallback;
}

async function loadModels() {
  try {
    const response = await fetch("/api/video-models");
    const data = await response.json();

    if (!response.ok || !Array.isArray(data.data)) {
      return;
    }

    availableModels = data.data;
    modelSelect.innerHTML = "";

    for (const model of availableModels) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = model.name || model.id;
      modelSelect.append(option);
    }

    if (availableModels.some((model) => model.id === preferredModel)) {
      modelSelect.value = preferredModel;
    }

    syncModelOptions();
  } catch (error) {
    console.warn("Не удалось загрузить список моделей", error);
  }
}

function syncModelOptions() {
  const model = availableModels.find((item) => item.id === modelSelect.value);

  if (!model) {
    return;
  }

  replaceOptions(ratioSelect, model.supported_aspect_ratios);
  replaceOptions(durationSelect, model.supported_durations, (value) => `${value} сек`);
  replaceOptions(resolutionSelect, model.supported_resolutions);
}

function replaceOptions(select, values = [], label = (value) => value) {
  if (!values.length) {
    return;
  }

  const currentValue = select.value;
  select.innerHTML = "";

  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label(value);
    select.append(option);
  }

  if (values.includes(currentValue) || values.includes(Number(currentValue))) {
    select.value = currentValue;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const formData = new FormData(form);
  const prompt = String(formData.get("prompt")).trim();

  if (!prompt) {
    promptInput.focus();
    return;
  }

  showGenerating(prompt);

  try {
    const result = await generateVideo(prompt, {
      model: formData.get("model"),
      aspect_ratio: formData.get("ratio"),
      duration: formData.get("duration"),
      resolution: formData.get("resolution"),
    });

    if (result.polling_url) {
      await pollVideoByUrl(result.polling_url);
      return;
    }

    await pollVideo(result.id);
  } catch (error) {
    showError(error);
  }
});

enhanceButton.addEventListener("click", async () => {
  const prompt = promptInput.value.trim();

  if (!prompt) {
    promptInput.focus();
    return;
  }

  enhanceButton.disabled = true;
  enhanceButton.textContent = "Улучшаю...";
  setStatus("промпт", "active");

  try {
    promptInput.value = await enhancePrompt(prompt);
    currentPrompt.textContent = "Промпт улучшен через Gemma.";
    setStatus("готово", "done");
  } catch (error) {
    showError(error);
  } finally {
    enhanceButton.disabled = false;
    enhanceButton.textContent = "Улучшить промпт";
  }
});

resetButton.addEventListener("click", () => {
  clearInterval(progressTimer);
  clearTimeout(pollingTimer);
  form.reset();
  resultVideo.pause();
  resultVideo.removeAttribute("src");
  resultVideo.load();
  resultVideo.classList.add("hidden");
  loader.classList.add("hidden");
  placeholder.classList.remove("hidden");
  currentPrompt.textContent = "Промпт пока не задан.";
  generateButton.disabled = false;
  setStatus("готово", "idle");
});

modelSelect.addEventListener("change", syncModelOptions);
loadModels();
