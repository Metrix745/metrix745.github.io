// 3D viewer for projects/3d-design-printing.html.
// Each tab in the page lists the STL files of one design. STL files are in
// millimeters with Z up, the way slicers expect them.
import {
  Box3, BufferGeometry, DoubleSide, EdgesGeometry, Group, HemisphereLight, DirectionalLight,
  LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, PerspectiveCamera,
  Scene, Vector3, WebGLRenderer, OrbitControls, STLLoader, toCreasedNormals,
} from "./vendor/three-0.188.0.min.js";

const PART_COLOR = "#8fb0c6";
const EDGE_COLOR = "#1b4d6f";
const CREASE_ANGLE = Math.PI / 7;
const FIELD_OF_VIEW = 30;

const viewer = document.querySelector("[data-design-viewer]");
const stage = viewer.querySelector(".design-stage");
const canvas = viewer.querySelector("canvas");
const status = viewer.querySelector(".design-status");
const tabs = [...viewer.querySelectorAll('[role="tab"]')];
const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const view = createView();
const models = new Map();
let selected = null;

function createView() {
  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const scene = new Scene();
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 100);
  const key = new DirectionalLight("#ffffff", 2.2);
  key.position.set(-1, 1.5, 1);
  camera.add(key);
  scene.add(camera, new HemisphereLight("#ffffff", "#8a98a3", 1.8));

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = !reducedMotion.matches;
  controls.autoRotateSpeed = 1.2;
  // Let a finger still scroll the page up and down over the model.
  canvas.style.touchAction = "pan-y";

  let model = null;
  let framePending = false;
  let onScreen = true;
  let lastFrame = 0;

  function requestFrame() {
    if (framePending || !onScreen) return;
    framePending = true;
    requestAnimationFrame((now) => {
      framePending = false;
      const seconds = Math.min((now - lastFrame) / 1000, 0.1);
      lastFrame = now;
      const moving = controls.update(seconds);
      renderer.render(scene, camera);
      if (moving || controls.autoRotate) requestFrame();
    });
  }

  // Closest distance that keeps the whole model in frame while it turns.
  function fitDistance(size, elevation) {
    const tanY = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    const tanX = tanY * camera.aspect;
    const radius = Math.hypot(size.x, size.z) / 2;
    let distance = 0;
    for (let turn = 0; turn < Math.PI * 2; turn += Math.PI / 18) {
      for (const height of [-size.y / 2, size.y / 2]) {
        const across = radius * Math.sin(turn);
        const toward = radius * Math.cos(turn);
        const up = height * Math.cos(elevation) - toward * Math.sin(elevation);
        const depth = height * Math.sin(elevation) + toward * Math.cos(elevation);
        distance = Math.max(distance, Math.abs(across) / tanX + depth, Math.abs(up) / tanY + depth);
      }
    }
    return distance * 1.08;
  }

  function resetView() {
    if (!model) return;
    const [azimuth, elevation] = model.angles.map((degrees) => (degrees * Math.PI) / 180);
    const distance = fitDistance(model.size, elevation);
    camera.near = distance / 100;
    camera.far = distance * 10;
    camera.updateProjectionMatrix();
    controls.minDistance = distance / 5;
    controls.maxDistance = distance * 1.6;
    camera.position.setFromSphericalCoords(distance, Math.PI / 2 - elevation, azimuth);
    controls.target.set(0, 0, 0);
    requestFrame();
  }

  function show(next) {
    if (model) scene.remove(model.group);
    model = next;
    scene.add(model.group);
    controls.autoRotate = !reducedMotion.matches;
    resetView();
  }

  function clear() {
    if (model) scene.remove(model.group);
    model = null;
    requestFrame();
  }

  new ResizeObserver(() => {
    const { clientWidth, clientHeight } = stage;
    if (!clientWidth || !clientHeight) return;
    renderer.setSize(clientWidth, clientHeight, false);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    resetView();
  }).observe(stage);

  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    requestFrame();
  }).observe(stage);

  controls.addEventListener("change", requestFrame);
  controls.addEventListener("start", () => { controls.autoRotate = false; });

  // Scrolling the page must not zoom the model until the reader has clicked it.
  stage.addEventListener("wheel", (event) => {
    if (document.activeElement !== canvas) event.stopPropagation();
  }, { capture: true });

  function act(action) {
    controls.autoRotate = false;
    action();
    requestFrame();
  }

  // OrbitControls multiplies the camera distance by this, so smaller is closer.
  const zoom = (magnification) => controls.dollyIn(1 / magnification);
  const step = Math.PI / 18;
  const keys = {
    ArrowLeft: () => controls.rotateLeft(step),
    ArrowRight: () => controls.rotateLeft(-step),
    ArrowUp: () => controls.rotateUp(step),
    ArrowDown: () => controls.rotateUp(-step),
    "+": () => zoom(1.2),
    "=": () => zoom(1.2),
    "-": () => zoom(1 / 1.2),
    0: resetView,
  };
  canvas.addEventListener("keydown", (event) => {
    if (!keys[event.key] || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    act(keys[event.key]);
  });

  const buttons = {
    in: () => zoom(1.3),
    out: () => zoom(1 / 1.3),
    reset: resetView,
  };
  for (const button of viewer.querySelectorAll("[data-view-action]")) {
    button.addEventListener("click", () => act(buttons[button.dataset.viewAction]));
  }

  return { show, clear };
}

async function loadModel(tab) {
  const parts = JSON.parse(tab.dataset.parts);
  const loader = new STLLoader();
  const group = new Group();
  // STL is Z up, three.js is Y up.
  group.rotation.x = -Math.PI / 2;

  const loaded = await Promise.all(parts.map((part) => loader.loadAsync(part.file)));
  loaded.forEach((raw, index) => {
    const { color = PART_COLOR, opacity = 1, lines = opacity < 1 ? 0.35 : 0.6 } = parts[index];
    const transparent = opacity < 1;
    const shape = new BufferGeometry().setAttribute("position", raw.getAttribute("position"));
    const surface = new Mesh(
      toCreasedNormals(shape, CREASE_ANGLE),
      new MeshStandardMaterial({
        color, opacity, transparent, roughness: 0.7, side: DoubleSide,
        depthWrite: !transparent, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }),
    );
    const edges = new LineSegments(
      new EdgesGeometry(shape, 25),
      new LineBasicMaterial({ color: EDGE_COLOR, transparent: true, opacity: lines }),
    );
    group.add(surface, edges);
  });

  group.updateMatrixWorld(true);
  const box = new Box3().setFromObject(group);
  group.position.sub(box.getCenter(new Vector3()));
  const angles = (tab.dataset.view || "35,28").split(",").map(Number);
  return { group, size: box.getSize(new Vector3()), angles };
}

function setStatus(message) {
  status.textContent = message;
  status.hidden = !message;
}

async function select(tab) {
  if (tab === selected) return;
  selected = tab;
  tabs.forEach((other, index) => {
    const active = other === tab;
    other.setAttribute("aria-selected", String(active));
    other.tabIndex = active ? 0 : -1;
    panels[index].hidden = !active;
  });
  // On phones the tabs are a swipeable row, so bring the chosen one into it.
  const row = tab.parentElement;
  row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;

  const name = tab.textContent.trim();
  canvas.setAttribute("aria-label", `3D model: ${name}. Use the arrow keys to rotate, plus and minus to zoom, and 0 to reset.`);
  if (!view) {
    stage.style.backgroundImage = `url("${tab.querySelector("img").src}")`;
    return;
  }

  view.clear();
  setStatus(`Loading ${name}…`);
  try {
    if (!models.has(tab)) models.set(tab, loadModel(tab));
    const model = await models.get(tab);
    if (tab !== selected) return;
    view.show(model);
    setStatus("");
  } catch (error) {
    models.delete(tab);
    console.error(error);
    if (tab === selected) setStatus(`The ${name} model could not be loaded.`);
  }
}

function tabFromAddress() {
  return tabs.find((tab) => `#${tab.getAttribute("aria-controls")}` === window.location.hash);
}

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    select(tab);
    history.replaceState(null, "", `#${tab.getAttribute("aria-controls")}`);
  });
  tab.addEventListener("keydown", (event) => {
    const last = tabs.length - 1;
    const index = tabs.indexOf(tab);
    const target = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    tabs[target].focus();
    tabs[target].click();
  });
}
window.addEventListener("hashchange", () => {
  const tab = tabFromAddress();
  if (tab) select(tab);
});

if (!view) {
  viewer.classList.add("no-webgl");
  viewer.querySelector(".design-hint").textContent = "This browser can't show the 3D models, so these are still pictures.";
}
viewer.classList.add("is-ready");
select(tabFromAddress() || tabs[0]);
