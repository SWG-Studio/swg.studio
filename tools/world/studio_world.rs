//! Bevy 0.19. Register StudioWorld("tatooine") on a private authoritative App.
//! Replicate StudioProp and Transform through the realm's normal replication system.
use bevy::prelude::*;
use std::{
    fs,
    time::{Duration, Instant},
};

pub struct StudioWorld(pub &'static str);

#[derive(Component)]
pub struct StudioProp {
    pub id: u32,
    pub asset: String,
    pub model: String,
}

#[derive(Resource)]
struct Layer {
    planet: &'static str,
    revision: String,
    next: Instant,
}

impl Plugin for StudioWorld {
    fn build(&self, app: &mut App) {
        app.insert_resource(Layer {
            planet: self.0,
            revision: String::new(),
            next: Instant::now(),
        })
        .add_systems(Update, refresh);
    }
}

fn parse(line: &str) -> Option<(StudioProp, Transform)> {
    let mut row = line.split_whitespace();
    let prop = StudioProp {
        id: row.next()?.parse().ok()?,
        asset: row.next()?.into(),
        model: row.next()?.into(),
    };
    let mut f = || row.next()?.parse::<f32>().ok();
    let (east, up, north) = (f()?, f()?, f()?);
    let (w, i, j, k) = (f()?, f()?, f()?, f()?);
    Some((
        prop,
        Transform::from_xyz(-east, up, north).with_rotation(Quat::from_xyzw(i, -j, -k, w)),
    ))
}

fn refresh(
    mut commands: Commands,
    mut layer: ResMut<Layer>,
    live: Query<Entity, With<StudioProp>>,
    assets: Option<Res<AssetServer>>,
) {
    if Instant::now() < layer.next {
        return;
    }
    layer.next = Instant::now() + Duration::from_millis(500);
    let Ok(data) = fs::read_to_string("studio-world/objects.txt") else {
        return;
    };
    let mut lines = data.lines();
    let Some(head) = lines.next() else {
        return;
    };
    if !head.starts_with(&format!("bevy {} ", layer.planet)) {
        return;
    }
    if head != layer.revision {
        let Some(rows) = lines.map(parse).collect::<Option<Vec<_>>>() else {
            return;
        };
        for entity in &live {
            commands.entity(entity).despawn();
        }
        for (prop, transform) in rows {
            let model = prop.model.clone();
            let mut entity = commands.spawn((prop, transform));
            if let Some(server) = &assets {
                entity.insert(WorldAssetRoot(
                    server.load(GltfAssetLabel::Scene(0).from_asset(model)),
                ));
            }
        }
        layer.revision = head.to_owned();
        return; // Commands must run before the next poll acknowledges this revision.
    }
    let Ok(proof) = fs::read_to_string("studio-world/request.txt") else {
        return;
    };
    if proof.starts_with(&format!("{head} "))
        && fs::read_to_string("studio-world/receipt.txt").ok().as_ref() != Some(&proof)
    {
        let _ = fs::write("studio-world/receipt.txt", proof);
    }
}
