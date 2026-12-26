pub fn exchange(
    s: &mut (impl std::io::Read + std::io::Write),
    job: &navi_vm::wire::Job,
) -> anyhow::Result<serde_json::Value> {
    navi_vm::wire::send(s, job)?;
    let reply: serde_json::Value = navi_vm::wire::recv(s)?;
    let id = reply.get("id").and_then(serde_json::Value::as_str);
    if id != Some(job.id.as_str()) {
        anyhow::bail!("reply id mismatch");
    }
    let generation = reply.get("generation").and_then(serde_json::Value::as_str);
    if generation != Some(job.generation.as_str()) {
        anyhow::bail!("reply generation mismatch");
    }
    let result = reply.get("result").and_then(serde_json::Value::as_object);
    let result = result.ok_or_else(|| anyhow::anyhow!("reply result must be an object"))?;
    Ok(serde_json::Value::Object(result.clone()))
}
pub fn serve(
    s: &mut (impl std::io::Read + std::io::Write),
    generation: &str,
    run: impl FnOnce(&navi_vm::wire::Job) -> anyhow::Result<serde_json::Value>,
) -> anyhow::Result<()> {
    let job: navi_vm::wire::Job = navi_vm::wire::recv(s)?;
    let now = || -> anyhow::Result<u64> {
        Ok(std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs())
    };
    job.validate(generation, now()?)?;
    let result = run(&job)?;
    job.validate(generation, now()?)?;
    navi_vm::wire::send(
        s,
        &serde_json::json!({
            "id": job.id,
            "generation": generation,
            "result": result,
        }),
    )
}
