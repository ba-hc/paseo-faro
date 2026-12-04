# Running Faro

On the machine that runs the Paseo daemon (Paseo 0.18+):

```bash
paseo plugin install git:ba-hc/paseo-faro --ref v1.25.0
```

Nothing to build. To update, install the new tag and run `paseo plugin reload faro`. For 24/7 use, run the daemon as a boot service.
