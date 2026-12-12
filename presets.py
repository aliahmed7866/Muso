"""Hand-picked examples from public Spotify playlists, 12 December 2026.

Popular and Trending are editorial selections, not an ordered chart or live feed.
Only names and song titles are bundled. No user data, artwork or audio.
Today’s Top Hits, Top Tracks of 2026 Global, Indie Pop Hits, 100 Greatest R&B Songs of the Streaming Era, R&B Weekly, RapCaviar, Indie India, Hot Hits Hindi, Alternative 90s, Hot Hits UK & Ireland, Rock Classics, Dance Hits, Hot Hits Punjabi, African Heat, Afro Hits, Soft Rock, Viva Latino, K-Pop ON! (온), Hot Country, Jazz Classics, lofi beats, Hot Hits Pakistan, Viral Hits
"""

GENRES = {
    "Pop": {
        "Olivia Rodrigo": "the cure",
        "Tate McRae": "Housewife",
        "Taylor Swift": "The Fate of Ophelia",
        "Harry Styles": "Coming Up Roses",
    },
    "Indie": {
        "Djo": "End of Beginning",
        "The Marías": "No One Noticed",
        "beabadoobee": "Glue Song",
        "sombr": "back to friends",
    },
    "R&B": {
        "SZA": "Snooze",
        "Frank Ocean": "Pink + White",
        "Beyoncé": "CUFF IT",
        "USHER": "On Me",
    },
    "Hip Hop": {
        "Don Toliver": "VOGUE (feat. Tame Impala & FKA Twigs)",
        "Gunna": "COUNT UP",
        "Offset": "I Did",
    },
    "Desi Pop": {
        "Paresh Pahuja": "Dooron Dooron",
        "Shashwat Sachdev": "Gehra Hua (From \"Dhurandhar\")",
        "Navjot Ahuja": "Khat",
        "Noor": "Aarzu",
    },
    "Alternative": {
        "Radiohead": "No Surprises",
        "Portishead": "Glory Box",
        "Massive Attack": "Angel",
        "Fontaines D.C.": "Japan",
    },
    "Rock": {
        "Nirvana": "Come As You Are",
        "Queen": "Another One Bites The Dust",
        "AC/DC": "Thunderstruck",
        "Pink Floyd": "Wish You Were Here",
    },
    "Dance": {
        "Dom Dolla": "DANGER DANGER (feat. Skepta)",
        "Prospa": "Free Your Mind",
        "Bebe Rexha": "New Religion",
        "Bushbaby": "Back To Funk",
    },
    "Punjabi": {
        "Karan Aujla": "Ashke",
        "Jasmine Sandlas": "LAAVAN",
        "Talwiinder": "Haseen",
        "Guru Randhawa": "Sirra",
    },
    "Afrobeats": {
        "Asake": "Forgiveness",
        "Davido": "B4 B4 (with Mayorkun & FOLA)",
        "Ayra Starr": "Ms. Paper (feat. Theodora)",
        "BNXN": "If You Like",
    },
    "Soft Rock": {
        "Billy Joel": "Vienna",
        "Fleetwood Mac": "Everywhere - 2017 Remaster",
        "Chicago": "If You Leave Me Now",
    },
    "Latin": {
        "Bad Bunny": "DtMF",
        "KAROL G": "BbY WOW",
        "Ozuna": "Malas Ideas",
    },
    "K-pop": {
        "BTS": "SWIM",
        "TAEYEON": "Unspecial",
        "BIGBANG": "GiiiRIP",
        "ENHYPEN": "I Want You",
    },
    "Country": {
        "Ella Langley": "Choosin' Texas",
        "Luke Combs": "Be By You",
        "Kacey Musgraves": "Mexico Honey",
    },
    "Jazz": {
        "Chet Baker": "Autumn Leaves",
        "Louis Armstrong": "Mack the Knife",
        "Frank Sinatra": "Fly Me To The Moon",
    },
    "Lo-fi": {
        "Unmade Bed": "Fan Season",
        "Billy Scarwet": "Mistral",
        "Skywhirl": "tulips",
    },
    "Bollywood": {
        "Sachin-Jigar": "Tu Mil Jaaye (From \"KING\")",
        "Vishal Mishra": "Tum Ho Toh (From \"Saiyaara\")",
        "Rito Riba": "Dilruba Dilnasheen",
        "Goldie Sohel": "Nazar Lagi",
    },
    "Pakistani Pop": {
        "Samar Jafri": "Chalo Door Kahin",
        "Abdul Hannan": "Khasara",
        "Maanu": "Jhol",
        "Hamza Malik": "Alfaaz",
    },
}

SONGS = {artist: track for artists in GENRES.values() for artist, track in artists.items()}
SONGS.update({
    "Olivia Dean": "Man I Need",
    "Noah Kahan": "Willing and Able",
    "The Goo Goo Dolls": "Iris",
    "Michael Jackson": "Billie Jean",
    "Justin Bieber": "Beauty And A Beat",
    "ADÉLA": "Nicole Kidman",
    "Carly Rae Jepsen": "Run Away With Me",
    "Natasha Bedingfield": "Pocketful of Sunshine",
    "SIENNA SPIRO": "Great Expectation",
    "Cloonee": "Good Girl",
    "Malcolm Todd": "Earrings",
})

POPULAR = ["Olivia Dean","Taylor Swift","Djo","Noah Kahan","sombr","Bad Bunny","BTS","The Goo Goo Dolls","Michael Jackson","Justin Bieber"]
TRENDING = ["Tate McRae","ADÉLA","Don Toliver","Carly Rae Jepsen","Natasha Bedingfield","SIENNA SPIRO","Cloonee","Olivia Rodrigo","Fontaines D.C.","Malcolm Todd"]


def snapshot():
    return dict(genres=list(GENRES), artists={genre: list(names) for genre, names in GENRES.items()},
                songs=SONGS, popular=POPULAR, trending=TRENDING, month='Dec 2026')
