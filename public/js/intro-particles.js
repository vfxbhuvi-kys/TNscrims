(() => {
  'use strict';

  const intro = document.getElementById('intro');
  const canvas = document.getElementById('introParticles');
  const context = canvas instanceof HTMLCanvasElement ? canvas.getContext('2d') : null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  if (!intro || !canvas || !context) return;

  const colors = [
    '255,255,255',
    '184,213,255',
    '196,174,255',
    '255,177,210'
  ];
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let particles = [];
  let frame = 0;
  let lastFrameTime = 0;

  function createParticle() {
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      velocityX: (Math.random() - 0.5) * 8,
      velocityY: (Math.random() - 0.5) * 8,
      swirl: (Math.random() - 0.5) * 32,
      radius: 0.6 + Math.random() * 1.4,
      opacity: 0.24 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      color: colors[Math.floor(Math.random() * colors.length)]
    };
  }

  function resize() {
    const bounds = intro.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    const particleCount = Math.min(190, Math.max(70, Math.round(width * height / 5500)));
    particles = Array.from({ length: particleCount }, createParticle);

    if (reducedMotion.matches) draw(0, 0, false);
  }

  function draw(time, delta, animate) {
    context.clearRect(0, 0, width, height);

    for (const particle of particles) {
      if (animate) {
        const offsetX = particle.x - width / 2;
        const offsetY = particle.y - height / 2;
        const distance = Math.max(60, Math.hypot(offsetX, offsetY));
        const rotation = particle.swirl * delta / distance;

        particle.x += particle.velocityX * delta - offsetY * rotation;
        particle.y += particle.velocityY * delta + offsetX * rotation;

        if (particle.x < -4) particle.x = width + 4;
        if (particle.x > width + 4) particle.x = -4;
        if (particle.y < -4) particle.y = height + 4;
        if (particle.y > height + 4) particle.y = -4;
      }

      const shimmer = 0.72 + Math.sin(time * 0.0016 + particle.phase) * 0.28;
      context.beginPath();
      context.fillStyle = `rgba(${particle.color},${particle.opacity * shimmer})`;
      context.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
      context.fill();
    }
  }

  function animate(time) {
    if (document.hidden || intro.classList.contains('is-closing') || reducedMotion.matches) {
      frame = 0;
      return;
    }

    const delta = lastFrameTime ? Math.min((time - lastFrameTime) / 1000, 0.05) : 0;
    lastFrameTime = time;
    draw(time, delta, true);
    frame = window.requestAnimationFrame(animate);
  }

  function stop() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    lastFrameTime = 0;
  }

  function start() {
    stop();

    if (reducedMotion.matches || document.hidden || intro.classList.contains('is-closing')) {
      draw(0, 0, false);
      return;
    }

    frame = window.requestAnimationFrame(animate);
  }

  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', start);
  intro.addEventListener('animationstart', (event) => {
    if (event.animationName === 'introReveal') stop();
  });
  intro.addEventListener('animationend', (event) => {
    if (event.animationName === 'introReveal') stop();
  });

  if (typeof reducedMotion.addEventListener === 'function') {
    reducedMotion.addEventListener('change', start);
  } else {
    reducedMotion.addListener(start);
  }

  resize();
  start();
})();
